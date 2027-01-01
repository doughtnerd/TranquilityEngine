// The World's scan for what the core frame cannot draw yet (`worldScan.ts`; ADR 0834, task F2), driven through its own
// interface: a scan allocates nothing once what it found was said, it reads the main view's post-processing as
// `resolvePostEffects` does (that function is the oracle: the scan reads the same rules without making its values), and
// a World claimed after `releaseWorld` is warned from nothing said.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, type QualityTier } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../../../index";
import { loadModel, type ModelMesh } from "../../../scene/models";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { staticBlockRoute } from "../../staticBlocks";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Environment, Fog, FogVolume, LensFlare, Light, PostProcessing, ReflectionProbe } from "../../components";
import { LightProbeVolume } from "../../probeVolume/LightProbeVolume";
import { Graphics } from "../../Graphics";
import { worldLightmaps } from "../../lightmaps/worldLightmaps";
import { giCameraPlan, giRules } from "../../gi/giRules";
import { planCameraPasses } from "../../passPlan";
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
const VIEW_KEYS = new Set(["post", "depthOfField", "motionBlur", "ssr", "ssgi", "taa", "upscaling", "fxaa"]);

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

/** How global illumination gathers the main view's light on this tier, or null: what Babylon's path plans its passes by. */
const gathered = (orthographic: boolean) => {
  const t = Graphics.tier;
  return giCameraPlan(giRules(t.globalIllumination, t.tracedReflections, { webgpu: true, manyLights: t.manyLights !== "off", indirectLighting: "auto" }), t.antialias, !orthographic, false);
};

/** The oracle: what the scan says for the main view, read from `resolvePostEffects`' answer as wave 1's scan read it. */
function expected(settings: PostProcessing | null, orthographic: boolean): string[] {
  const t = Graphics.tier;
  const effects = resolvePostEffects(settings, t, orthographic).composer;
  if (!effects) return [];
  const out: string[] = [];
  if (effects.bloom || effects.colorGrading || effects.lut || effects.vignette || effects.chromaticAberration || effects.autoExposure || effects.panini || effects.filmGrain || effects.sslf) out.push("post");
  if (effects.depthOfField) out.push("depthOfField");
  if (effects.motionBlur) out.push("motionBlur");
  const passes = planCameraPasses(effects, false, null, false, null, 0, 0, false, false, false, null, { gi: gathered(orthographic) }).passes;
  if (passes.includes("ssr")) out.push("ssr");
  if (passes.includes("ssgi")) out.push("ssgi");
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

  it("says neither screen-space effect of a view that global illumination gathers, whose rays stand for them, and each of any other", () => {
    Graphics._apply("High");
    const own: QualityTier = { ...Graphics.tier, antialias: "taa", ssr: "high", ssgi: "high" };
    const camera = GameObject.create("camera");
    const view = camera.addBehavior(Camera, { projection: "perspective" } as never);
    camera.addBehavior(PostProcessing, { screenSpaceReflections: true, screenSpaceGI: true } as never);
    const said = (values: Partial<QualityTier>): string[] => {
      vi.spyOn(Graphics, "tier", "get").mockReturnValue({ ...own, ...values });
      const warnings = new WorldWarnings();
      new WorldScan(warnings).sync(World.require());
      return warnings.saidKeys().filter((key) => key.startsWith("ss") || /illumination|reflections/i.test(key)).sort();
    };
    const both = ["ssgi", "ssr"];
    expect(said({ globalIllumination: "off", tracedReflections: "high" })).toEqual(both);
    expect(said({ globalIllumination: "medium", tracedReflections: "medium" })).toEqual([]);
    expect(said({ globalIllumination: "high", tracedReflections: "off" })).toEqual(["ssr"]);
    // the World's probes alone gather no view, nor is one gathered whose noise nothing finishes, nor one of parallel lines
    expect(said({ globalIllumination: "low", tracedReflections: "low" })).toEqual(both);
    expect(said({ globalIllumination: "high", tracedReflections: "high", antialias: "off" })).toEqual(both);
    view.projection = "orthographic";
    expect(said({ globalIllumination: "high", tracedReflections: "high" })).toEqual(both);
    view.projection = "perspective";
    // nor any of a scene that keeps its bake
    GameObject.create("environment").addBehavior(Environment, { indirectLighting: "baked" } as never);
    expect(said({ globalIllumination: "high", tracedReflections: "high" })).toEqual(both);
  });

  it("says fog graphs only where volumetric fog runs, and nothing of a fog the core makes itself", () => {
    const said = (): string[] => {
      const warnings = new WorldWarnings();
      new WorldScan(warnings).sync(World.require());
      return warnings.saidKeys().filter((key) => key.startsWith("fog"));
    };
    Graphics._apply("High");
    const fog = GameObject.create("fog").addBehavior(Fog, { mode: "none" } as never) as unknown as Fog;
    expect(said()).toEqual([]);
    for (const values of [{ mode: "linear" }, { heightFog: true }, { volumetric: true }] as Partial<Fog>[]) {
      Object.assign(fog, { mode: "none", heightFog: false, volumetric: false }, values);
      expect(said(), JSON.stringify(values)).toEqual([]);
    }
    fog.material = "mist.mat.json";
    expect(said()).toEqual(["fogGraphs"]);
    Graphics._apply("Low"); // no volumetric fog: nothing would run the graph
    expect(said()).toEqual([]);
    fog.enabled = false;
    const volume = GameObject.create("volume").addBehavior(FogVolume, { material: "smoke.mat.json" } as never) as unknown as FogVolume;
    expect(said()).toEqual([]);
    Graphics._apply("High");
    fog.enabled = true;
    fog.material = "";
    expect(said()).toEqual(["fogGraphs"]);
    volume.enabled = false;
    expect(said()).toEqual([]);
  });

  it("allocates nothing in a steady scan of a World whose things were said", async () => {
    Graphics._apply("High");
    const add = (name: string, type: never, values: Record<string, unknown> = {}) => GameObject.create(name).addBehavior(type, values as never);
    add("sun", Light as never, { type: "directional", castShadows: true });
    add("lamp", Light as never, { type: "point" });
    add("environment", Environment as never, { map: "studio.env" });
    add("fog", Fog as never, { volumetric: true, material: "mist.mat.json" });
    add("flare", LensFlare as never);
    const camera = GameObject.create("camera");
    camera.addBehavior(Camera, { projection: "perspective" } as never);
    camera.addBehavior(PostProcessing, { bloom: true, vignette: true, filmGrain: "fine", ambientOcclusion: true } as never);
    const world = World.require();
    const warnings = new WorldWarnings();
    const scan = new WorldScan(warnings);
    for (let i = 0; i < SCAN_EVERY * 20; i++) scan.sync(world);
    expect(warnings.saidKeys()).toEqual(expect.arrayContaining(["fogGraphs", "lensFlares", "post"]));
    // The scan goes on (not every key it can say is said), so every 30th sync below is a whole scan.
    expect(warnings.saidKeys().length).toBeLessThan(26);
    const sampled = await steadyAllocations(/render\/(core\/frame\/(worldScan|cannotDraw)|postEffects)\.ts/, () => scan.sync(world), { frames: SCAN_EVERY * 200, tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000);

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

  describe("what a drawn renderer asks for", () => {
    /** A one-triangle glTF with a COLOR_0 stream. */
    const triangle = ((): string => {
      const bin = new Uint8Array(36 + 48 + 8);
      bin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), 0);
      bin.set(new Uint8Array(new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]).buffer), 36);
      bin.set(new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), 84);
      const json = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: "Tri", mesh: 0 }],
        meshes: [{ name: "Tri", primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }] }],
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
    })();

    it("says nothing of vertex colours: the core draws them (task D3′)", async () => {
      Graphics._apply("Low");
      Assets.addSource(Assets.fromObject({ "coloured.gltf": triangle }));
      await loadModel("coloured.gltf");
      GameObject.create("drawn").addBehavior(MeshRenderer, { mesh: "coloured.gltf" } as never);
      const warnings = new WorldWarnings();
      new WorldScan(warnings).sync(World.require());
      expect(warnings.saidKeys()).toEqual([]); // nor of the studio room, which lights it (task D13a)
    });

    it("does not count a disabled renderer, and says one enabled later within the scan's period", () => {
      Graphics._apply("Low");
      const renderer = GameObject.create("drawn").addBehavior(MeshRenderer, { mesh: "builtin:cube", variant: "winter" } as never) as MeshRenderer;
      renderer.enabled = false;
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      scan.sync(World.require());
      expect(warnings.hasSaid("materialVariants")).toBe(false);
      renderer.enabled = true;
      for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
      expect(warnings.hasSaid("materialVariants")).toBe(false); // between scans
      scan.sync(World.require());
      expect(warnings.hasSaid("materialVariants")).toBe(true);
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

    describe("the environment, whose light the core draws (task D13a)", () => {
      it("says nothing of the studio room, of a map's light and skybox, nor of a sky", () => {
        Graphics._apply("Low");
        cube();
        const env = GameObject.create("environment").addBehavior(Environment, { map: "" } as never) as Environment;
        for (const map of ["", "room.hdr", "a.sky.json"]) {
          Object.assign(env, { map, skybox: true });
          expect(scanOnce().saidKeys(), map).toEqual([]);
        }
      });
    });

    describe("lights the core lights differently", () => {
      it("says nothing of a sun that casts shadows on a tier with shadows (its cascades are drawn, task D7'), nor of a lamp's shadows (task D9s), nor of virtual shadow maps (task D8b‴)", () => {
        Graphics._apply("High");
        try {
          expect(Graphics.tier.shadows).not.toBe("off");
          light("sun", { type: "directional", castShadows: true });
          for (const virtual of [false, true]) {
            Graphics.virtualShadows = virtual;
            expect(scanOnce().saidKeys()).toEqual([]);
          }
          light("lamp", { type: "spot", castShadows: true });
          light("bulb", { type: "point", castShadows: true });
          // the lights themselves have their own rows
          expect(scanOnce().saidKeys().filter((key) => key !== "localLights")).toEqual([]);
        } finally {
          Graphics.virtualShadows = true;
        }
      });

      it("says nothing of area lights, cookies and IES profiles, which the core draws (task D9b)", () => {
        Graphics._apply("Low");
        light("panel", { type: "area" });
        light("sun", { type: "directional", cookie: "leaves.png" });
        light("torch", { type: "spot", iesProfile: "torch.ies" });
        expect(scanOnce().saidKeys()).toEqual([]);
      });

      it("says nothing of the lights the core lights with: several suns, point and spot lights, lights of some layers", () => {
        Graphics._apply("Low");
        light("sun", { type: "directional", cullingMask: ~(1 << 3) });
        light("moon", { type: "directional" });
        light("lamp", { type: "point" });
        light("torch", { type: "spot", cullingMask: 1 });
        light("ambient", { type: "ambient", cullingMask: 1 << 3 });
        cube().node.layer = 3;
        expect(scanOnce().saidKeys()).toEqual([]);
      });

      it("says nothing of a renderer that draws with its scene's bake (task LM)", async () => {
        Graphics._apply("Low");
        const node = (id: string, components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, ...components] });
        const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const bake = { format: "myco.lightmaps@1", settings: {}, inputHash: "0123456789abcdef", atlases: [{ width: 64, height: 64, light: "light-0.png" }], renderers: { wall: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] } } };
        Assets.addSource(
          Assets.fromObject({
            "scenes/room.scene.json": { format: "myco.scene@5", nodes: [node("wall", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }]), node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }])] },
            "scenes/room.lightmaps/lightmaps.json": bake,
            "scenes/room.lightmaps/light-0.png": png,
          }),
        );
        await SceneManager.load("scenes/room.scene.json");
        const warnings = new WorldWarnings();
        const scan = new WorldScan(warnings);
        scan.sync(World.require());
        const wall = World.require()._componentsOfType(MeshRenderer).find((r) => r.node.name === "wall")!;
        expect(worldLightmaps(World.require()).slotsOf(wall)).not.toBeNull(); // it draws with its lightmap
        for (let i = 1; i <= SCAN_EVERY; i++) scan.sync(World.require());
        expect([warnings.saidKeys().filter((key) => /lightmap/i.test(key)), lines("lightmap")]).toEqual([[], []]);
      });
    });

    describe("material changes (drawn on the GPU since task D21′: the scan says nothing of them)", () => {
      it("says nothing for a property override, a material instance that sets values or a shared Material a script changed", () => {
        Graphics._apply("Low");
        const drawn = cube("drawn", { materials: ["m/a.material.json"] });
        drawn.setMaterialProperty("color", Color.from("#ff0000"));
        drawn.setMaterialProperty("roughness", 0.2, 1);
        const other = cube("other", { material: "m/b.material.json" });
        other.getMaterialInstance(0).setFloat("roughness", 0.1);
        const third = cube("third", { material: "m/c.material.json" });
        Material.shared("m/c.material.json").setColor("color", Color.from("#00ff00"));
        const assigned = new Material("m/e.material.json");
        assigned.setFloat("metalness", 1);
        third.setSharedMaterial(2, assigned);
        const warnings = scanOnce(SCAN_EVERY * 3);
        expect(warnings.hasSaid("materialOverrides")).toBe(false);
        expect(lines("material changes")).toEqual([]);
        expect(lines("materialOverrides")).toEqual([]);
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
      const sampled = await steadyAllocations(/render\/core\/frame\/(worldScan|cannotDraw)\.ts/, () => scan.sync(World.require()), { frames: SCAN_EVERY * 200, tries: 40 });
      expect(sampled).toEqual([]);
    }, 120_000);
  });

  describe("meshes, partition and LOD groups, which the core draws (D14, D24)", () => {
    /** The keys the scan said of these before the core drew them. */
    const NEW_KEYS = ["impostors", "morphTargets"];
    /** Every key a scan of the World says. */
    const scanKeys = (syncs = 1): string[] => {
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < syncs; i++) scan.sync(World.require());
      return warnings.saidKeys();
    };
    /** The keys among those that a scan of the World says. */
    const newKeysSaid = (syncs = 1): string[] => scanKeys(syncs).filter((k) => NEW_KEYS.includes(k));
    /** A drawn renderer on a model whose one mesh has `extra` (its LOD data or morph targets). */
    const drawnWith = (extra: Record<string, unknown>): void => {
      const mesh = { name: "m", data: { positions: new Float32Array(9), normals: null, uvs: null, indices: new Uint32Array([0, 1, 2]), groups: [] }, surfaces: [], ...extra };
      injected.set("fake.glb", [mesh]);
      GameObject.create("drawn").addBehavior(MeshRenderer, { mesh: "fake.glb" } as never);
    };
    const lodsOf = (more: Record<string, unknown>) => ({ levels: [], occluder: null, bounds: [0, 0, 0, 1, 1, 1], pixelError: 1, ...more });

    it("says nothing for a World holding none of them", () => {
      Graphics._apply("High");
      drawnWith({ lods: lodsOf({}) });
      GameObject.create("group").addBehavior(LODGroup, { fade: "none" } as never);
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /cluster|impostor|morph|static blocks|HLOD|crossfade/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for a drawn mesh with a cluster mesh: clusters draw it (task D8b″)", () => {
      Graphics._apply("Low");
      drawnWith({ lods: lodsOf({ clusters: { key: "k", mesh: {} } }) });
      expect(scanKeys(SCAN_EVERY * 2)).not.toContain("clusters");
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /cluster/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for a drawn mesh whose model has a baked impostor: its card is drawn at its level (task D14 part 2)", () => {
      Graphics._apply("Low");
      drawnWith({ lods: lodsOf({ impostor: { level: 1 } }) });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /impostor/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for a drawn mesh with morph targets: a MeshRenderer gives no weights on either path, and the skinning drawer's drawables are morphed (task D14 part 1)", () => {
      Graphics._apply("Low");
      drawnWith({ morphTargets: [{ name: "smile", positions: null, normals: null }] });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /morph/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for static blocks (a streamed cell's block, held or waiting), as the GPU draws them (task D24)", () => {
      Graphics._apply("Low");
      const cell = { key: 7, header: { origin: [0, 0, 0] as const }, json: { statics: null }, draws: { words: new Uint32Array(0), floats: new Float32Array(0), rows: 0 } };
      staticBlockRoute(World.require()).blocks.show(cell, 1); // no apply half attached: the block waits
      expect(scanKeys(SCAN_EVERY * 2)).not.toContain("staticBlocks");
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /static blocks|staticBlocks/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for HLOD proxies (a decoded proxy), as the GPU draws them (task D24)", () => {
      Graphics._apply("Low");
      hlodProxiesOf(World.require()).decoded.push({ header: {} as never, meshes: [] });
      expect(scanKeys(SCAN_EVERY * 2)).not.toContain("hlodProxies");
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /HLOD|hlodProxies/.test(String(c[0])))).toHaveLength(0);
    });

    it("says nothing for LOD crossfade (an enabled group set to crossfade on a tier that allows it), as the GPU draws it (task D24)", () => {
      const group = GameObject.create("group").addBehavior(LODGroup, {} as never) as LODGroup;
      Graphics._apply("High");
      expect(Graphics.tier.lodCrossfade).toBe(true);
      group.fade = "crossfade";
      expect(scanKeys(SCAN_EVERY * 2)).not.toContain("lodCrossfade");
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /crossfade/i.test(String(c[0])))).toHaveLength(0);
    });

    it("says neither key, and allocates nothing in a steady scan of a World holding none of them or all", async () => {
      Graphics._apply("Low");
      drawnWith({ lods: lodsOf({}), morphTargets: [] });
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.saidKeys().filter((k) => NEW_KEYS.includes(k))).toEqual([]);
      const sampled = await steadyAllocations(/render\/core\/frame\/(worldScan|cannotDraw)\.ts/, () => scan.sync(World.require()), { frames: SCAN_EVERY * 200, tries: 40 });
      expect(sampled).toEqual([]);
      // A World holding every one (and a cluster mesh): nothing is said of them either.
      injected.clear();
      drawnWith({ lods: lodsOf({ clusters: { key: "k", mesh: {} }, impostor: { level: 1 } }), morphTargets: [{ name: "a", positions: null, normals: null }] });
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.saidKeys().filter((k) => NEW_KEYS.includes(k))).toEqual([]);
    }, 120_000);
  });

  it("says the probe volumes that bake on load, and nothing of reflection probes or of a volume with baked data (task D13b)", () => {
    Graphics._apply("Low");
    GameObject.create("probe").addBehavior(ReflectionProbe, { refresh: "everyFrame" } as never);
    const volume = GameObject.create("volume").addBehavior(LightProbeVolume, { refresh: "baked", bakedData: "a.lpv" } as never) as LightProbeVolume;
    const warnings = new WorldWarnings();
    const scan = new WorldScan(warnings);
    const later = (): void => {
      for (let i = 0; i < SCAN_EVERY; i++) scan.sync(World.require());
    };
    later();
    expect(warnings.saidKeys()).toEqual([]);
    volume.bakedData = "";
    volume.enabled = false;
    later();
    expect(warnings.saidKeys()).toEqual([]);
    volume.enabled = true;
    later();
    expect(warnings.saidKeys()).toEqual(["probeVolumeBakes"]);
  });

  it("forgets what was said when the World is let go, and says it again for the next", () => {
    Graphics._apply("Low");
    GameObject.create("flare").addBehavior(LensFlare, {} as never);
    const warnings = new WorldWarnings();
    const scan = new WorldScan(warnings);
    for (let i = 0; i < SCAN_EVERY + 1; i++) scan.sync(World.require());
    expect(warnings.saidKeys()).toEqual(["lensFlares"]);
    expect(warnings.hasSaid("lensFlares")).toBe(true);
    scan.releaseWorld();
    expect(warnings.saidKeys()).toEqual([]);
    expect(warnings.hasSaid("lensFlares")).toBe(false);
    const next = new World("runtime", {}, { name: "next" });
    World._runIn(next, () => GameObject.create("flare").addBehavior(LensFlare, {} as never));
    scan.sync(next); // the first sync after a release scans at once
    expect(warnings.saidKeys()).toEqual(["lensFlares"]);
    const said = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("lens flares"));
    expect(said).toHaveLength(2);
  });
});

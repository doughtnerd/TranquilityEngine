// ADR 0690 §3, §4, §6: baking a scene end to end with the committed wasm core, into a project in memory: a ground plane
// under a baked directional light writes its atlas, direction texture and `lightmaps.json`, whose texels decode to the
// light; the input hash notices moved renderers and changed settings; Clear removes the folder; a mixed light bakes
// only its bounces; a light probe volume set to baked gets its `.lpv` from the tracer; the models it bakes get stored
// lightmap UVs first (ADR 0695).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodePng, encodePng } from "../../../engine/core/png";
import { Assets, Engine, Quaternion, SceneManager } from "../../../engine/index";
import { Terrain } from "../../../myco";
import { Light, MeshRenderer } from "../../../engine/render/components";
import { parseLightmaps, placementOf } from "../../../engine/render/lightmaps/format";
import { decodeRGBD } from "../../../engine/render/lightmaps/rgbd";
import { DEFAULT_LIGHTMAP_SETTINGS, type LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { worldLightmaps } from "../../../engine/render/lightmaps/worldLightmaps";
import { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import { decodeProbeVolume } from "../../../engine/render/probeVolume/lpvFile";
import { defaultSky, formatSky } from "../../../engine/sky/skyFormat";
import type { EditorProject } from "../../../editor/projects";
import { closeTestProject, MemoryFileSystem, openTestProject, ROOT } from "../../../editor/testing";
import { joinPath } from "../../../editor/projects";
import { bakeLightmaps, clearLightmaps, lightmapStatus, type LightmapBakeOptions } from "./bake";
import { loadWasmBakeCore, type BakeCore } from "./bakeCore";
import { sceneInputs } from "./sceneInputs";
import { memoryLightmapUvCache, setLightmapUvHost } from "../../../engine/models/lightmapUv/cache";
import { lightmapUvsFor } from "../../../engine/models/lightmapUv/generate";
import { projectLightmapUvStore } from "../../../editor/lightmapUvStore";

const SCENE = "scenes/room.scene.json";
const FOLDER = "scenes/room.lightmaps";
const DOWN = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // +Z turned to −Y
const node = (id: string, components: object[], transform: object = {}) => ({ id, name: id, components: [{ type: "engine.Transform", data: transform }, ...components] });
// Black everywhere as the sky shader draws it (ADR 0727): no clouds, no sun or moon glow; the sun Light as authored
// (a sky that drives it would set its light, ADR 0809).
const BLACK_SKY = { ...defaultSky(), mode: "gradient" as const, gradient: { zenith: "#000000", horizon: "#000000", ground: "#000000", sharpness: 2 }, clouds: [], sunDisc: { ...defaultSky().sunDisc, enabled: false }, moon: { ...defaultSky().moon, enabled: false }, lighting: { ...defaultSky().lighting, driveSunLight: false } };

function room(lightMode: "baked" | "mixed", extra: object[] = []) {
  return {
    format: "myco.scene@5",
    nodes: [
      ...extra,
      node("ground", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:plane", contributeGI: true } }]),
      node("sun", [{ type: "engine.Light", data: { type: "directional", intensity: 2, bakeMode: lightMode } }], { rotation: DOWN }),
      node("sky", [{ type: "engine.Environment", data: { map: "asset:skies/black.sky.json" } }]),
      node("probes", [{ type: "engine.LightProbeVolume", data: { size: [2, 2, 2], spacing: 2, refresh: "baked" } }], { position: [0, 2, 0] }),
    ],
  };
}

/** Small and quick: a 10 m plane at 1.6 texels a metre is a 16 × 16 chart. */
const SETTINGS: LightmapSettings = { ...DEFAULT_LIGHTMAP_SETTINGS, texelsPerUnit: 1.6, maxAtlasSize: 64, samples: 16, bounces: 1 };

describe("baking lightmaps (ADR 0690)", () => {
  let engine: Engine;
  let project: EditorProject;
  let fs: MemoryFileSystem;

  const open = async (lightMode: "baked" | "mixed" = "baked", extraNodes: object[] = [], extraFiles: Record<string, string | Uint8Array> = {}) => {
    ({ project, fs } = await openTestProject({ [SCENE]: JSON.stringify(room(lightMode, extraNodes)), "skies/black.sky.json": formatSky(BLACK_SKY), ...extraFiles }));
    Assets.clearSources();
    Assets.addSource(project.assets);
    engine = await Engine.create({ headless: true });
    await SceneManager.load(SCENE);
    engine.step(1 / 60);
  };
  const sceneNode = () => engine.world.sceneNodes[0]!;
  const options = (extra: Partial<LightmapBakeOptions> = {}): LightmapBakeOptions => ({ world: engine.world, sceneNode: sceneNode(), scenePath: SCENE, settings: SETTINGS, project, ...extra });
  const file = (path: string) => fs.files.get(joinPath(ROOT, path));
  /** The irradiance (over π, red) at the middle texel of the ground's chart. */
  const middleTexel = async () => {
    const json = parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string)).file!;
    const place = placementOf(json.renderers.ground, 0)!;
    const png = await decodePng(file(`${FOLDER}/light-0.png`) as Uint8Array);
    const [sx, sy, ox, oy] = place.scaleOffset;
    const x = Math.floor((0.5 * sx + ox) * png.width), y = Math.floor((0.5 * sy + oy) * png.height);
    const c = [0, 0, 0];
    decodeRGBD(png.data, y * png.width + x, c);
    return c[0]!;
  };

  beforeEach(() => {
    Assets.clearSources();
  });
  afterEach(() => {
    engine?.dispose();
    Assets.clearSources();
    closeTestProject();
  });

  it("writes the atlas, its direction texture and lightmaps.json, whose texels decode to the light", async () => {
    await open();
    const progress: string[] = [];
    const result = await bakeLightmaps(options({ onProgress: (p) => progress.push(p.stage) }));
    expect(result.lightmapped).toBe(1);
    expect(result.problems).toEqual([]);
    expect(result.rays).toBeGreaterThan(0);
    expect(progress).toContain("atlas");
    expect(result.written).toEqual(expect.arrayContaining([`${FOLDER}/light-0.png`, `${FOLDER}/dir-0.png`, `${FOLDER}/lightmaps.json`]));
    const { file: json, problems } = parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string));
    expect(problems).toEqual([]);
    expect(json!.atlases).toEqual([{ width: 32, height: 32, light: "light-0.png", direction: "dir-0.png" }]);
    expect(json!.settings).toEqual(SETTINGS);
    expect(Object.keys(json!.renderers)).toEqual(["ground"]);
    // A directional light of intensity 2 straight down on a plane facing up: E/π = 2 (RGBD keeps about 1 %).
    expect(await middleTexel()).toBeCloseTo(2, 1);
    const dir = await decodePng(file(`${FOLDER}/dir-0.png`) as Uint8Array);
    expect([dir.width, dir.channels, dir.depth]).toEqual([32, 4, 8]);
    expect(lightmapStatus(project.assets, SCENE, sceneInputs(engine.world, sceneNode(), SETTINGS).inputHash).state).toBe("current");
  });

  it("reads as out of date when a static renderer moves or the settings change", async () => {
    await open();
    await bakeLightmaps(options());
    const status = () => lightmapStatus(project.assets, SCENE, sceneInputs(engine.world, sceneNode(), SETTINGS).inputHash).state;
    expect(status()).toBe("current");
    expect(lightmapStatus(project.assets, SCENE, sceneInputs(engine.world, sceneNode(), { ...SETTINGS, samples: 32 }).inputHash).state).toBe("outOfDate");
    engine.world._componentsOfType(MeshRenderer)[0]!.node.transform!.position.set(0, 1, 0);
    engine.step(1 / 60);
    expect(status()).toBe("outOfDate");
  });

  it("clears the scene's bake", async () => {
    await open();
    await bakeLightmaps(options());
    expect(await clearLightmaps(project, SCENE)).toBe(true);
    expect([...fs.files.keys()].some((k) => k.includes("room.lightmaps"))).toBe(false);
    expect(lightmapStatus(project.assets, SCENE, "").state).toBe("none");
    expect(await clearLightmaps(project, SCENE)).toBe(false);
  });

  describe("read by the World that draws the scene", () => {
    /** Frames of the World, as the mesh feature begins one, and what the ground drew with in each: its image's bytes and rectangle. */
    const drawing = () => {
      const lightmaps = worldLightmaps(engine.world), ground = engine.world._componentsOfType(MeshRenderer)[0]!;
      const seen: string[] = [];
      const frames = (n: number) => {
        for (let i = 0; i < n; i++) {
          engine.world.advanceClock(1 / 60);
          lightmaps.beginFrame();
          const slot = lightmaps.slotsOf(ground)?.slot(0);
          const now = slot ? `${slot.atlas.lightUrl} ${slot.atlas.directionUrl} ${[...slot.scaleOffset]}` : "none";
          if (now !== seen[seen.length - 1]) seen.push(now);
        }
      };
      return { seen, frames };
    };
    /**
     * The project, its lightmap files written so slowly that the World draws longer than the quiet time after each (the
     * light probes' file, written after them, is not the lightmaps').
     */
    const slow = (frames: (n: number) => void, broken = ""): LightmapBakeOptions["project"] => {
      const drawn = async (write: Promise<void>) => (await write, frames(100));
      return Object.assign(Object.create(project) as EditorProject, {
        writeBinary: (path: string, bytes: Uint8Array) => {
          if (path === `${FOLDER}/${broken}`) return Promise.reject(new Error("the disk is full"));
          return path.startsWith(FOLDER) ? drawn(project.writeBinary(path, bytes)) : project.writeBinary(path, bytes);
        },
        writeFile: (path: string, text: string) => drawn(project.writeFile(path, text)),
        deleteFile: (path: string) => drawn(project.deleteFile(path)),
        deleteFolder: (path: string) => drawn(project.deleteFolder(path)),
      });
    };
    const FINER: LightmapSettings = { ...SETTINGS, texelsPerUnit: 3.2 };

    it("draws the old bake until the new one is written whole, then that one, however slow its writes and whatever was heard before (Q24)", async () => {
      await open();
      const { seen, frames } = drawing();
      frames(1);
      await bakeLightmaps(options({ project: slow(frames) }));
      frames(1); // the frame after the bake's end, not a quiet time later
      expect(seen).toHaveLength(2);
      expect(seen[0]).toBe("none");
      Assets.notifyChanged(`${FOLDER}/lightmaps.json`); // a checkout's word of the JSON alone
      frames(100);
      const before = seen.length;
      await bakeLightmaps(options({ settings: FINER, project: slow(frames) }));
      expect(seen).toHaveLength(before);
      frames(1);
      expect(seen).toHaveLength(before + 1);
      expect(seen[before]).toContain(project.assets.get(`${FOLDER}/light-0.png`) as string);
      frames(100);
      expect(seen).toHaveLength(before + 1);
    });

    it("reads the folder once more though a write of the bake threw, and the bake after it as ever", async () => {
      await open();
      await bakeLightmaps(options());
      const { seen, frames } = drawing();
      frames(1);
      await expect(bakeLightmaps(options({ settings: FINER, project: slow(frames, "dir-0.png") }))).rejects.toThrow("the disk is full");
      expect(seen).toHaveLength(1);
      frames(1);
      expect(seen).toHaveLength(2); // what the disk holds: the new image beside the old ones
      await bakeLightmaps(options({ settings: FINER, project: slow(frames) }));
      expect(seen).toHaveLength(2);
      frames(1);
      expect(seen).toHaveLength(3);
      expect(seen[2]).toContain(project.assets.get(`${FOLDER}/dir-0.png`) as string);
    });

    it("leaves the old bake whole when an image of the new one can't be encoded (Q37)", async () => {
      await open();
      await bakeLightmaps(options());
      const { seen, frames } = drawing();
      frames(1);
      const before = new Map(fs.files);
      const real = await loadWasmBakeCore();
      // a baker whose direction image is short of texels: the light's is encoded, and that one can't be
      const core: BakeCore = {
        kind: "wasm",
        loadScene: async (scene) => {
          const loaded = await real.loadScene(scene);
          return {
            bakeAtlas: async (...args) => ({ ...(await loaded.bakeAtlas(...args)), direction: new Float32Array(3) }),
            bakeProbes: (...args) => loaded.bakeProbes(...args),
            dispose: () => loaded.dispose(),
          };
        },
      };
      await expect(bakeLightmaps(options({ settings: FINER, core }))).rejects.toThrow("fewer samples");
      expect([...fs.files].filter(([path, content]) => before.get(path) !== content).map(([path]) => path)).toEqual([]);
      frames(100);
      expect(seen).toHaveLength(1);
    });

    it("draws without lightmaps once the bake is cleared", async () => {
      await open();
      await bakeLightmaps(options());
      const { seen, frames } = drawing();
      frames(1);
      await clearLightmaps(slow(frames) as EditorProject, SCENE);
      expect(seen).toHaveLength(1);
      frames(1);
      expect(seen[1]).toBe("none");
    });
  });

  it("bakes only a mixed light's bounces: a lone plane under it stays dark", async () => {
    await open("mixed");
    const mixed = sceneInputs(engine.world, sceneNode(), SETTINGS);
    expect(mixed.lights[0]!.values[19]).toBe(1);
    await bakeLightmaps(options());
    expect(await middleTexel()).toBeLessThan(0.02);
    engine.world._componentsOfType(Light)[0]!.bakeMode = "baked";
    expect(sceneInputs(engine.world, sceneNode(), SETTINGS).inputHash).not.toBe(mixed.inputHash);
    await bakeLightmaps(options());
    expect(await middleTexel()).toBeCloseTo(2, 1);
  });

  it("fills light probe volumes set to baked from the tracer, as .lpv files the volume is pointed at", async () => {
    await open();
    const pointed: string[] = [];
    const result = await bakeLightmaps(options({ useProbeBake: (volume, ref) => (pointed.push(`${volume.node.name} ${ref}`), null) }));
    const path = "scenes/room.probes/probes.lpv";
    expect(result.written).toContain(path);
    expect(pointed).toEqual([`probes asset:${path}`]);
    const data = decodeProbeVolume(file(path) as Uint8Array);
    expect(data.grid.counts).toEqual([2, 2, 2]);
    expect(data.bounces).toBe(1);
    // Above the plane, under a directional light of 2 straight down: c0 is at least I/4 = 0.5 (plus the plane's bounce).
    expect(data.coeffs[0]).toBeGreaterThan(0.45);
    expect(Array.from(data.validity).every((v) => v > 0.99)).toBe(true);
    expect(engine.world._componentsOfType(LightProbeVolume)).toHaveLength(1);
  });

  it("stores lightmap UVs for the models it bakes first, and none for a model no lightmapped renderer uses (ADR 0695)", async () => {
    // A box whose texture UVs overlap on every face, with no second set: `auto` generates one.
    const box = ["o Crate", ...[[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map((v) => `v ${v.join(" ")}`), "vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1"];
    for (const f of [[1, 2, 3, 4], [6, 5, 8, 7], [5, 1, 4, 8], [2, 6, 7, 3], [4, 3, 7, 8], [5, 6, 2, 1]]) box.push(`f ${f.map((v, i) => `${v}/${i + 1}`).join(" ")}`);
    const obj = new TextEncoder().encode(`${box.join("\n")}\n`);
    setLightmapUvHost({ generate: (source) => lightmapUvsFor(source), cache: memoryLightmapUvCache(), store: projectLightmapUvStore() });
    try {
      await open("baked", [
        node("crate", [{ type: "engine.MeshRenderer", data: { mesh: "asset:models/crate.obj", contributeGI: true } }], { position: [0, 1, 0] }),
        node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "asset:models/prop.obj" } }], { position: [3, 1, 0] }),
      ], { "models/crate.obj": obj, "models/prop.obj": obj });
      const stages: string[] = [];
      const result = await bakeLightmaps(options({ onProgress: (p) => stages.push(p.stage) }));
      expect(stages[0]).toBe("uvs");
      expect(file("models/crate.obj.lightmapuv")).toBeInstanceOf(Uint8Array);
      expect(file("models/prop.obj.lightmapuv")).toBeUndefined();
      expect(result.problems).toEqual([]);
      expect(result.lightmapped).toBe(2);
    } finally {
      setLightmapUvHost(null);
    }
  }, 60_000);

  it("reflects and emits what a surface's textures draw, texel by texel (the meta pass)", async () => {
    // A ceiling half a metre over the ground, facing it, emitting through a texture black on one half and white on the
    // other; the sun can't reach past it. The ground under the white half is lit, under the black half barely.
    const half = await encodePng({ width: 2, height: 1, channels: 4, depth: 8, data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]) });
    const glow = { format: "myco.material@1", shader: "lit", color: "#000000", emission: "#ffffff", emissionIntensity: 1, emissionMap: "asset:textures/half.png" };
    const ceiling = node("ceiling", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/glow.material.json", contributeGI: true } }], { position: [0, 0.5, 0], rotation: [1, 0, 0, 0] });
    await open("baked", [ceiling], { "materials/glow.material.json": JSON.stringify(glow), "textures/half.png": half });
    const result = await bakeLightmaps(options({ settings: { ...SETTINGS, samples: 64 } }));
    expect(result.problems).toEqual([]);
    const json = parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string)).file!;
    const place = placementOf(json.renderers.ground, 0)!;
    const png = await decodePng(file(`${FOLDER}/light-0.png`) as Uint8Array);
    const at = (u: number) => {
      const [sx, sy, ox, oy] = place.scaleOffset;
      const x = Math.floor((u * sx + ox) * png.width), y = Math.floor((0.5 * sy + oy) * png.height);
      const c = [0, 0, 0];
      decodeRGBD(png.data, y * png.width + x, c);
      return c[0]!;
    };
    const [a, b] = [at(0.2), at(0.8)];
    expect(Math.max(a, b)).toBeGreaterThan(0.2);
    expect(Math.max(a, b)).toBeGreaterThan(5 * Math.min(a, b));
  });


  it("traces a terrain that contributes GI: it shadows and bounces light, as Unreal's landscapes do", async () => {
    // The ground plane shrunk to a metre and turned to face down a metre over a flat grey terrain lit by the sun: its
    // light is what bounces off the terrain (all but the patch its own shadow darkens), none without it.
    const terrain = (contributeGI: boolean) => node("land", [{ type: "engine.Terrain", data: { terrain: "asset:terrain/flat.terrain.json", contributeGI, receiveGI: "lightProbes" } }], { position: [-32, -1, -32] });
    const files = { "terrain/flat.terrain.json": JSON.stringify({ format: "myco.terrain@1", size: [64, 64], height: 10, heightmap: "", splat: [], layers: [{ tint: "#808080" }] }) };
    const bounce = async (contributeGI: boolean) => {
      await open("baked", [terrain(contributeGI)], files);
      const t = engine.world._componentsOfType(Terrain)[0]!;
      for (let i = 0; i < 100 && !t.loaded; i++) await new Promise((r) => setTimeout(r, 5));
      expect(t.loaded).toBe(true);
      const plane = engine.world._componentsOfType(MeshRenderer)[0]!.node.transform!;
      plane.rotation = Quaternion.fromEuler(Math.PI, 0, 0);
      plane.scale = [0.1, 1, 0.1];
      engine.step(1 / 60);
      const result = await bakeLightmaps(options({ settings: { ...SETTINGS, texelsPerUnit: 16, samples: 128 } }));
      expect(result.problems).toEqual([]);
      const light = await middleTexel();
      engine.dispose();
      closeTestProject();
      return light;
    };
    const without = await bounce(false), traced = await bounce(true);
    expect(without).toBeLessThan(0.01);
    // Grey #808080 (0.216 linear) under E/π = 2 reflects 0.43; the shadowed patch takes about a fifth of the view.
    expect(traced).toBeGreaterThan(0.25);
    expect(traced).toBeLessThan(0.45);
  });


  it("lights a turned mesh on the side its normals face in the world", async () => {
    // The ground turned 60° about x (facing up and toward +z) and the sun shining straight at that face: E/π = 2 there.
    // Normals turned the other way (by the matrix's inverse rather than its inverse transpose) would face away from it.
    await open();
    const lights = engine.world._componentsOfType(Light);
    lights[0]!.node.transform!.rotation = Quaternion.fromEuler((150 * Math.PI) / 180, 0, 0);
    engine.world._componentsOfType(MeshRenderer)[0]!.node.transform!.rotation = Quaternion.fromEuler(Math.PI / 3, 0, 0);
    engine.step(1 / 60);
    const result = await bakeLightmaps(options());
    expect(result.problems).toEqual([]);
    expect(await middleTexel()).toBeCloseTo(2, 1);
  });

  it("gives a terrain that receives GI a lightmap of its own, its texels a heightmap cell times its scale, under its node's key", async () => {
    // A flat terrain under the sun, a metre below the ground plane: its lightmap holds the sun's E/π = 2 in the open and
    // a slab's shadow under it; set to the light probes it gets none.
    const files = { "terrain/flat.terrain.json": JSON.stringify({ format: "myco.terrain@1", size: [64, 64], height: 10, heightmap: "", splat: [], layers: [{ tint: "#808080" }] }) };
    const bake = async (receiveGI: string) => {
      const land = node("land", [{ type: "engine.Terrain", data: { terrain: "asset:terrain/flat.terrain.json", receiveGI, lightmapScale: 1 / 16 } }], { position: [-32, -1, -32] });
      const slab = node("slab", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true, receiveGI: "lightProbes" } }], { position: [-20, 0, -20], scale: [8, 0.5, 8] });
      await open("baked", [land, slab], files);
      const t = engine.world._componentsOfType(Terrain)[0]!;
      for (let i = 0; i < 100 && !t.loaded; i++) await new Promise((r) => setTimeout(r, 5));
      const result = await bakeLightmaps(options());
      expect(result.problems).toEqual([]);
      return parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string)).file!;
    };
    const json = await bake("lightmaps");
    const place = placementOf(json.renderers.land, 0)!;
    const atlas = json.atlases[place.atlas]!;
    const png = await decodePng(file(`${FOLDER}/${atlas.light}`) as Uint8Array);
    const at = (u: number, v: number) => {
      const [sx, sy, ox, oy] = place.scaleOffset;
      const c = [0, 0, 0];
      decodeRGBD(png.data, Math.floor((v * sy + oy) * png.height) * png.width + Math.floor((u * sx + ox) * png.width), c, atlas.scale ?? 1);
      return c[0]!;
    };
    expect(Math.round(place.scaleOffset[0] * png.width)).toBe(32); // the empty heightmap's 512 cells a side, / 16
    expect(at(0.1, 0.1)).toBeCloseTo(2, 1);
    expect(at(12 / 64, 12 / 64)).toBeLessThan(0.3); // under the slab (world x, z = −20)
    engine.dispose();
    closeTestProject();
    expect(Object.keys((await bake("lightProbes")).renderers)).toEqual(["ground"]);
  });

  it("casts a blended material's coloured shadow, as Lightmass's translucent shadows do", async () => {
    // A red sheet at half opacity a metre over the ground: the sun reaches the ground times lerp(1, red, 0.5).
    const glass = { format: "myco.material@1", shader: "lit", color: "#ff000080", alphaMode: "blend", doubleSided: true };
    const sheet = node("sheet", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/glass.material.json", contributeGI: true, receiveGI: "lightProbes" } }], { position: [0, 1, 0], scale: [2, 1, 2] });
    await open("baked", [sheet], { "materials/glass.material.json": JSON.stringify(glass) });
    const result = await bakeLightmaps(options());
    expect(result.problems).toEqual([]);
    const json = parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string)).file!;
    const place = placementOf(json.renderers.ground, 0)!;
    const png = await decodePng(file(`${FOLDER}/light-0.png`) as Uint8Array);
    const [sx, sy, ox, oy] = place.scaleOffset;
    const c = [0, 0, 0];
    decodeRGBD(png.data, Math.floor((0.4 * sy + oy) * png.height) * png.width + Math.floor((0.45 * sx + ox) * png.width), c);
    expect(c[0]).toBeCloseTo(2, 1);
    expect(c[1]).toBeCloseTo(1, 1);
    expect(c[2]).toBeCloseTo(1, 1);
  });

  it("gives a renderer lit by the light probes no texels, but still has it shadow what's under it", async () => {
    // A roof a metre over the ground, lit by the light probes: the ground under it is in its shadow, and it gets no
    // lightmap of its own (Unity's Receive GI: Light Probes).
    const roof = node("roof", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:plane", contributeGI: true, receiveGI: "lightProbes" } }], { position: [0, 1, 0], scale: [0.4, 1, 0.4] });
    await open("baked", [roof]);
    const result = await bakeLightmaps(options());
    expect(result.problems).toEqual([]);
    expect(result.lightmapped).toBe(1);
    expect(Object.keys(parseLightmaps(JSON.parse(file(`${FOLDER}/lightmaps.json`) as string)).file!.renderers)).toEqual(["ground"]);
    expect(await middleTexel()).toBeLessThan(0.2);
  });


  it("refuses a read-only project and stops when cancelled", async () => {
    await open();
    await expect(bakeLightmaps(options({ project: { ...project, canSave: false, name: "Sample" } }))).rejects.toThrow(/read-only/);
    const controller = new AbortController();
    controller.abort();
    await expect(bakeLightmaps(options({ signal: controller.signal }))).rejects.toThrow(/cancelled/);
    expect(file(`${FOLDER}/lightmaps.json`)).toBeUndefined();
  });
});

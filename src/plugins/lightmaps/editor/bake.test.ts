// ADR 0690 §3, §4, §6: baking a scene end to end with the committed wasm core, into a project in memory: a ground plane
// under a baked directional light writes its atlas, direction texture and `lightmaps.json`, whose texels decode to the
// light; the input hash notices moved renderers and changed settings; Clear removes the folder; a mixed light bakes
// only its bounces; a light probe volume set to baked gets its `.lpv` from the tracer; the models it bakes get stored
// lightmap UVs first (ADR 0695).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodePng } from "../../../engine/core/png";
import { Assets, Engine, SceneManager } from "../../../engine/index";
import { Light, MeshRenderer } from "../../../engine/render/components";
import { parseLightmaps, placementOf } from "../../../engine/render/lightmaps/format";
import { decodeRGBD } from "../../../engine/render/lightmaps/rgbd";
import { DEFAULT_LIGHTMAP_SETTINGS, type LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import { decodeProbeVolume } from "../../../engine/render/probeVolume/lpvFile";
import { defaultSky, formatSky } from "../../../engine/sky/skyFormat";
import type { EditorProject } from "../../../editor/projects";
import { closeTestProject, MemoryFileSystem, openTestProject, ROOT } from "../../../editor/testing";
import { joinPath } from "../../../editor/projects";
import { bakeLightmaps, clearLightmaps, lightmapStatus, type LightmapBakeOptions } from "./bake";
import { sceneInputs } from "./sceneInputs";
import { memoryLightmapUvCache, setLightmapUvHost } from "../../../engine/models/lightmapUv/cache";
import { lightmapUvsFor } from "../../../engine/models/lightmapUv/generate";
import { projectLightmapUvStore } from "../../../editor/lightmapUvStore";

const SCENE = "scenes/room.scene.json";
const FOLDER = "scenes/room.lightmaps";
const DOWN = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // +Z turned to −Y
const node = (id: string, components: object[], transform: object = {}) => ({ id, name: id, components: [{ type: "engine.Transform", data: transform }, ...components] });
// Black everywhere as the sky shader draws it (ADR 0727): no clouds, no sun or moon glow.
const BLACK_SKY = { ...defaultSky(), mode: "gradient" as const, gradient: { zenith: "#000000", horizon: "#000000", ground: "#000000", sharpness: 2 }, clouds: [], sunDisc: { ...defaultSky().sunDisc, enabled: false }, moon: { ...defaultSky().moon, enabled: false } };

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

  it("refuses a read-only project and stops when cancelled", async () => {
    await open();
    await expect(bakeLightmaps(options({ project: { ...project, canSave: false, name: "Sample" } }))).rejects.toThrow(/read-only/);
    const controller = new AbortController();
    controller.abort();
    await expect(bakeLightmaps(options({ signal: controller.signal }))).rejects.toThrow(/cancelled/);
    expect(file(`${FOLDER}/lightmaps.json`)).toBeUndefined();
  });
});

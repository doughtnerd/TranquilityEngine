// The tech demo's baked lighting (docs/design/techdemo/plan.md §5 M8; ADR 0690): the committed bake of the tavern and the
// market fronts (`scenes/main.lightmaps/`, made by `tools/bake-lightmaps.mjs` through the Lighting panel's own
// orchestration) parses as `myco.lightmaps@1` with no problems; its atlases decode at their recorded size; every entry
// is a static renderer of the scene and every static renderer has one; the bake's input hash is the scene's as the
// editor computes it (so the Lighting panel reads it as current, not "out of date"); the tavern's light probe volume is
// `refresh: "baked"` and its `.lpv`, traced by the same baker, loads with the volume's grid; and in the running game
// every lightmapped renderer finds its atlas slot without a warning.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, LightProbeVolume, MeshRenderer, SceneManager } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { decodePng } from "../core/png";
import { instantiateDocument } from "../editor";
import { LIGHTMAPS_FILE, parseLightmaps, type LightmapsFile } from "../render/lightmaps/format";
import { decodeRGBD } from "../render/lightmaps/rgbd";
import { sceneLightmapSettings } from "../render/lightmaps/settings";
import { lightmapNodeKey, worldLightmaps } from "../render/lightmaps/worldLightmaps";
import { loadProbeVolumeFile } from "../render/probeVolume/files";
import { probeGrid } from "../render/probeVolume/grid";
import { SH_FLOATS } from "../render/probeVolume/sh";
import { normalizeAssetPath } from "../scene/assetPath";
import type { SceneFile } from "../scene/SceneLoader";
import { lightmapsFolderOf } from "../scene/scenePath";
import { assetRefPath } from "../../editor/assetRefValues";
import { lightmapStatus } from "../../plugins/lightmaps/editor/bake";
import { sceneInputs, staticSurfacesReady } from "../../plugins/lightmaps/editor/sceneInputs";
import { Terrain } from "../../plugins/terrain/runtime/Terrain";
import { serveSampleUI } from "./sampleUI";

// Every script the sample's scene names registers here, as in techdemoSample.test.ts.
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
const SCENE = "scenes/main.scene.json";
const FOLDER = lightmapsFolderOf(SCENE);

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

const committed = (): LightmapsFile => {
  const { file, problems } = parseLightmaps(JSON.parse(readFileSync(join(SAMPLE, FOLDER, LIGHTMAPS_FILE), "utf8")), `${FOLDER}/${LIGHTMAPS_FILE}`);
  expect(problems).toEqual([]);
  return file!;
};

/** The scene in an Editor World (nothing runs), as the editor's scene tab and the bake tool build it. */
async function editorScene() {
  const project = await readProject(SAMPLE);
  Assets.clearSources();
  Assets.addSource(project.assets);
  const engine = await Engine.create({ headless: true, kind: "editor", project: project.settings });
  engines.push(engine);
  const file = project.assets.get(SCENE) as SceneFile;
  const sceneNode = instantiateDocument(engine.world, file, SCENE, { onProblem: () => {} });
  // The Lighting panel's mesh version: the mesh file's size in bytes ("" for built-in shapes).
  const meshVersion = (mesh: string) => {
    if (mesh.startsWith("builtin:")) return "";
    try {
      // A model's file, without the `#mesh` naming one of its meshes (as `tools/bake-lightmaps.mjs` reads it).
      return String(statSync(join(SAMPLE, assetRefPath(normalizeAssetPath(mesh)))).size);
    } catch {
      return "";
    }
  };
  await staticSurfacesReady(engine.world, sceneNode); // the terrain's heights, which its input hash reads
  return { project, engine, sceneNode, inputs: sceneInputs(engine.world, sceneNode, sceneLightmapSettings(file.settings), meshVersion) };
}

describe("tech demo lightmaps (M8)", () => {
  it("commits a myco.lightmaps@1 bake whose atlases decode at their recorded size and hold light", { timeout: 60_000 }, async () => {
    const raw = JSON.parse(readFileSync(join(SAMPLE, FOLDER, LIGHTMAPS_FILE), "utf8"));
    expect(raw.format).toBe("myco.lightmaps@1");
    const file = committed();
    expect(file.atlases.length).toBeGreaterThan(0);
    expect(file.settings.directional).toBe(true);
    for (const atlas of file.atlases) {
      const light = await decodePng(new Uint8Array(readFileSync(join(SAMPLE, FOLDER, atlas.light))));
      expect([light.width, light.height, light.channels, light.depth]).toEqual([atlas.width, atlas.height, 4, 8]);
      expect(atlas.direction).toBeTruthy();
      const dir = await decodePng(new Uint8Array(readFileSync(join(SAMPLE, FOLDER, atlas.direction!))));
      expect([dir.width, dir.height]).toEqual([atlas.width, atlas.height]);
      // Real light, not an empty bake: a good share of texels is lit, and nothing decodes to NaN. The scene is lit in
      // physical units (a 12,000 lux sun), past RGBD's 255, so the atlas carries a scale and almost nothing clips (a
      // texel at the top of RGBD's range, its D byte 1).
      expect(atlas.scale).toBeGreaterThan(1);
      const c = [0, 0, 0];
      let lit = 0, broken = 0, clipped = 0;
      for (let i = 0; i < atlas.width * atlas.height; i++) {
        decodeRGBD(light.data, i, c, atlas.scale);
        const sum = c[0]! + c[1]! + c[2]!;
        if (!Number.isFinite(sum)) broken++;
        else if (sum > 0.01) lit++;
        if (light.data[i * 4 + 3] === 1 && Math.max(light.data[i * 4]!, light.data[i * 4 + 1]!, light.data[i * 4 + 2]!) === 255) clipped++;
      }
      expect(broken).toBe(0);
      expect(lit / (atlas.width * atlas.height)).toBeGreaterThan(0.2);
      expect(clipped).toBeLessThan(16);
    }
  });

  it("has an entry for exactly the scene's static renderers, and the scene's input hash, so the editor reads it as current", async () => {
    const { project, inputs } = await editorScene();
    const file = committed();
    const keys = Object.keys(file.renderers).sort();
    // Renderers lit by the light probes (the scanned cliffs, rocks and trees) are traced but get no entry.
    const statics = inputs.renderers.filter((r) => r.renderer.receiveGI !== "lightProbes").map((r) => r.key);
    // The bay's terrain receives a lightmap of its own (ADR 0808 §3), under its node's key.
    expect(inputs.surfaces.map((s) => s.key)).toEqual(["terrain"]);
    expect(keys).toEqual([...statics, "terrain"].sort());
    expect(inputs.renderers.some((r) => r.renderer.receiveGI === "lightProbes" && r.renderer.mesh.includes("coastal_cliff"))).toBe(true);
    // The bay's terrain shadows and bounces light in the bake (ADR 0807 §3).
    expect(inputs.surfaces.map((s) => s.source.node.name)).toContain("Bay Terrain");
    // The tavern (station 7) and the market fronts (station 6) are what bakes.
    expect(keys.some((k) => k.startsWith("t-tavern/"))).toBe(true);
    expect(keys).toContain("v-market/v-square");
    expect(keys.some((k) => k.startsWith("v-village/v-house-0/"))).toBe(true);
    expect(keys.some((k) => k.startsWith("v-market/v-stall-0/"))).toBe(true);
    expect(keys).toContain("v-market/v-stall-0-crate"); // a model (a prefab instance root), given a second UV set on import
    expect(inputs.problems).toEqual([]);
    expect(file.inputHash).toBe(inputs.inputHash);
    expect(lightmapStatus(project.assets, SCENE, inputs.inputHash).state).toBe("current");
  });

  it("bakes the tavern's light probe volume with the lightmap tracer, and its .lpv loads with the volume's grid", async () => {
    const { inputs } = await editorScene();
    expect(inputs.probeVolumes).toHaveLength(1);
    const volume = inputs.probeVolumes[0]!;
    expect(lightmapNodeKey(volume.node)).toBe("t-tavern/probes");
    expect(volume.refresh).toBe("baked");
    const path = normalizeAssetPath(volume.bakedData);
    expect(path).toBe("scenes/main.probes/probes.lpv");
    expect(Assets.has(path)).toBe(true);
    const { data, error } = await loadProbeVolumeFile(Assets.url(path));
    expect(error).toBeNull();
    expect(data!.grid.counts).toEqual(probeGrid([volume.size.x, volume.size.y, volume.size.z], volume.spacing).counts);
    expect(data!.bounces).toBe(committed().settings.bounces);
    // Most probes are in open air (validity: the share of rays that didn't hit back faces), and the clearly valid ones
    // have light (the L0 terms of red, green and blue, `sh.ts`'s layout). Probes half inside a wall or table can be dark.
    const probes = [...data!.validity.keys()];
    expect(probes.filter((p) => data!.validity[p]! > 0.5).length / data!.grid.count).toBeGreaterThan(0.5);
    for (const p of probes.filter((q) => data!.validity[q]! > 0.75)) expect(data!.coeffs[p * SH_FLOATS]! + data!.coeffs[p * SH_FLOATS + 4]! + data!.coeffs[p * SH_FLOATS + 8]!).toBeGreaterThan(0);
  });

  it("gives every lightmapped renderer its atlas slot in the running game, without a warning", async () => {
    const warn = vi.spyOn(console, "warn");
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
    const engine = await Engine.create({ headless: true, project: project.settings });
    engines.push(engine);
    await SceneManager.load(SCENE);
    for (let i = 0; i < 5; i++) engine.step(1 / 60);
    const file = committed();
    const lightmaps = worldLightmaps(engine.world);
    lightmaps.beginFrame();
    const found: string[] = [];
    // Every renderer, active or not (the stations switch their heavy parts on near the camera): a lightmap belongs to it either way.
    for (const r of engine.world._componentsOfType(MeshRenderer)) {
      if (!r.contributeGI) continue;
      const key = lightmapNodeKey(r.node);
      if (key && file.renderers[key] && lightmaps.slotsOf(r)) found.push(key);
    }
    // The terrain, which isn't a renderer, finds its placement by its node (ADR 0808 §3).
    const terrain = engine.world._componentsOfType(Terrain).find((t) => lightmapNodeKey(t.node) === "terrain");
    const slot = terrain ? lightmaps.surfaceSlot(terrain.node) : null;
    expect(slot).not.toBeNull();
    const entry = file.renderers["terrain"]!;
    if (!("scaleOffset" in entry)) throw new Error("the terrain's entry is one placement");
    entry.scaleOffset.forEach((v, i) => expect(slot!.scaleOffset[i]).toBeCloseTo(v, 6));
    found.push("terrain");
    expect(found.sort()).toEqual(Object.keys(file.renderers).sort());
    expect(lightmaps.active).toBe(true);
    expect(engine.world._componentsOfType(LightProbeVolume).find((v) => lightmapNodeKey(v.node) === "t-tavern/probes")?.refresh).toBe("baked");
    const lightingWarnings = warn.mock.calls.map((c) => c.join(" ")).filter((m) => /lightmap|Contribute GI|probe/i.test(m));
    expect(lightingWarnings).toEqual([]);
  });
});

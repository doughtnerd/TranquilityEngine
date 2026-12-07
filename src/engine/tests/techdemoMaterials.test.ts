// The tech demo's M9 materials (docs/design/techdemo/plan.md §1.3, §2.2 rows 4 and 11, §3; ADR 0691): parallax occlusion
// on the village's cobbles, bricks, plaster, roof tiles and decks (ambientCG displacement maps; the pier's and the Dutch
// ship's own surfaces through their import sidecars), the tiers' parallax steps and subsurface quality, the curio
// shop's parallax tiles, and station 4's character study (the MakeHuman head, M9b: skin, eyes, eyebrows, eyelashes
// and hair) with its plaque. Headless, through the scene loader, the model importer and the parsers callers
// use: the scene loads with no warning.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Input, MeshRenderer, SceneManager } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseGraphics } from "../core/graphics";
import { parseMaterial, parallaxMode } from "../scene/material";
import { parseImportSettings } from "../scene/importSettings";
import { loadMeshes } from "../scene/models";
import { parseStringTable } from "../localisation/strings/format";
import { parseTranslation } from "../localisation/strings/translation";
import { serveSampleUI } from "./sampleUI";

// Every script the sample's scene names registers here.
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(SAMPLE, path), "utf8"));
const bare = (ref: string) => ref.replace(/^asset:/, "").split("#")[0]!;
const dataUrl = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

type Comp = { type: string; data?: Record<string, unknown> };
type Node = { id: string; parent?: string; prefab?: string; components?: Comp[] };
const componentsOf = (path: string, type: string): Record<string, unknown>[] => (json(path).nodes as Node[]).flatMap((n) => (n.components ?? []).filter((c) => c.type === type).map((c) => c.data ?? {}));
const material = (path: string) => {
  const { settings, problems } = parseMaterial(json(path), path);
  expect(problems, path).toEqual([]);
  return settings;
};

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  Input.inject.releaseAll();
  vi.restoreAllMocks();
});

describe("tech demo materials (M9)", () => {
  it("draws the village's cobbles, bricks, plaster, roof tiles and decks with parallax occlusion, every map in the project", async () => {
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    const surfaces = ["paving_square", "paving_yard", "house_a_walls", "house_b_walls", "house_c_walls", "house_a_roof", "retaining_wall", "regatta_deck", "pier_planks", "ship_hull", "gallery_pom"];
    for (const name of surfaces) {
      const m = material(`materials/${name}.material.json`);
      expect(m.heightMap, name).toMatch(/_height\.webp$/);
      expect(parallaxMode(m), name).toBe("occlusion");
      expect(m.heightScale, name).toBeGreaterThan(0);
      expect(m.heightScale, name).toBeLessThanOrEqual(0.08);
      for (const ref of [m.texture, m.normalMap, m.heightMap].filter(Boolean)) expect(Assets.has(bare(ref)), `${name}: ${ref}`).toBe(true);
    }
    // The comparison tile in the curio shop has the same maps with parallax off.
    expect(parallaxMode(material("materials/gallery_pom_flat.material.json"))).toBe("off");
    const curio = (json("prefabs/village/curio_shop.prefab.json").nodes as Node[]).flatMap((n) => n.components ?? []).filter((c) => c.type === "engine.MeshRenderer").map((c) => c.data!.material);
    expect(curio).toEqual(expect.arrayContaining(["asset:materials/gallery_pom.material.json", "asset:materials/gallery_pom_flat.material.json"]));
    // Every material drawing a set with a height map draws it (none was missed).
    for (const file of readdirSync(join(SAMPLE, "materials"))) {
      const m = material(`materials/${file}`);
      const set = /textures\/materials\/(\w+)_color\.jpg$/.exec(m.texture)?.[1];
      if (set && Assets.has(`textures/materials/${set}_height.webp`)) expect(m.heightMap, file).toBe(`asset:textures/materials/${set}_height.webp`);
    }
  });

  it("maps the pier's planks and the ship's hull to their parallax materials in the models' import settings", async () => {
    for (const [model, surface, mat] of [["modular_wooden_pier", "modular_wooden_pier_planks", "pier_planks"], ["dutch_ship_medium", "dutch_ship_medium_hull", "ship_hull"]] as const) {
      const path = `models/${model}.glb`;
      const { settings, problems } = parseImportSettings(json(`${path}.meta.json`), path);
      expect(problems).toEqual([]);
      expect(settings.materials).toEqual({ [surface]: `asset:materials/${mat}.material.json` });
      Assets.clearSources();
      Assets.addSource(Assets.fromObject({ [path]: dataUrl(new Uint8Array(readFileSync(join(SAMPLE, path)))), [`${path}.meta.json`]: json(`${path}.meta.json`) }));
      const meshes = await loadMeshes(`asset:${path}`);
      expect(meshes.flatMap((m) => m.surfaces.map((s) => s.name))).toContain(surface);
    }
  });

  it("sets parallax steps and subsurface quality per tier: off on Low, the most on Ultra and Cinematic", () => {
    const { graphics, problems } = parseGraphics(json("project.json").graphics);
    expect(problems).toEqual([]);
    const by = Object.fromEntries(graphics.tiers.map((t) => [t.name, [t.parallaxSteps, t.subsurface]]));
    expect(by).toEqual({ Low: [0, "off"], Medium: [8, "low"], High: [16, "medium"], Ultra: [32, "high"], Cinematic: [64, "high"] });
  });

  it("gives station 4 the MakeHuman head (skin, eyes, eyebrows, eyelashes, hair), a fill area light with contact shadows, and a plaque", async () => {
    const prefab = "prefabs/closeup/character_study.prefab.json";
    const renderers = componentsOf(prefab, "engine.MeshRenderer");
    const drawnWith = Object.fromEntries(renderers.filter((r) => typeof r.mesh === "string" && (r.mesh as string).startsWith("asset:models/")).map((r) => [r.mesh, r.material]));
    expect(drawnWith).toEqual({
      "asset:models/makehuman_head.glb": "asset:materials/c_skin.material.json",
      "asset:models/makehuman_eyes.glb": "asset:materials/c_eye.material.json",
      "asset:models/makehuman_eyebrows.glb": "asset:materials/c_eyebrows.material.json",
      "asset:models/makehuman_eyelashes.glb": "asset:materials/c_eyelashes.material.json",
      "asset:models/makehuman_hair.glb": "asset:materials/c_hair.material.json",
    });
    expect(renderers.some((r) => r.mesh === "asset:models/marble_bust_01.glb"), "the placeholder bust is gone").toBe(false);

    const skin = material("materials/c_skin.material.json");
    expect(skin.shader).toBe("skin");
    expect(skin.texture).toBe("asset:textures/makehuman/skin_color.jpg");
    expect(skin.translucency).toBeGreaterThan(0);
    expect(skin.scatteringRadius).toBeGreaterThan(0);
    for (const key of ["curvatureMap", "specularMap", "thicknessMap", "normalMap"] as const) expect(skin[key], key).toMatch(/^asset:textures\/closeup\/skin_/);

    const eye = material("materials/c_eye.material.json");
    expect(eye.shader).toBe("eye");
    expect(eye.irisTexture).toBe("asset:textures/makehuman/iris.png");
    expect(eye.scleraTexture).toBe("asset:textures/makehuman/sclera.png");
    expect(eye.irisDepth).toBeGreaterThan(0);
    expect(eye.limbalRingWidth).toBeGreaterThan(0);

    for (const name of ["c_hair", "c_eyebrows", "c_eyelashes"]) {
      const strands = material(`materials/${name}.material.json`);
      expect(strands.shader, name).toBe("hair");
      expect(strands.texture, name).toMatch(/^asset:textures\/makehuman\/\w+\.webp$/);
      expect(strands.flowMap, name).toMatch(/^asset:textures\/makehuman\/\w+_flow\.png$/);
      expect(strands.alphaCutoff, name).toBeGreaterThan(0);
      expect(strands.doubleSided, name).toBe(true);
    }

    const lights = componentsOf(prefab, "engine.Light");
    expect(lights.some((l) => l.type === "area" && l.contactShadows === true)).toBe(true);

    // Each eyeball's pupil (UV 0.5, 0.5) is its front: the vertex there is that eye's most forward (+Z) after import.
    const eyePath = "models/makehuman_eyes.glb";
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ [eyePath]: dataUrl(new Uint8Array(readFileSync(join(SAMPLE, eyePath)))), [`${eyePath}.meta.json`]: json(`${eyePath}.meta.json`) }));
    const [eyeMesh] = await loadMeshes(`asset:${eyePath}`);
    const { positions, uvs } = eyeMesh!.data;
    const pupils: number[] = [], front = [-1, -1], maxZ = [-Infinity, -Infinity];
    for (let i = 0; i < positions.length / 3; i++) {
      const side = positions[i * 3]! < 0 ? 0 : 1;
      if (Math.hypot(uvs![i * 2]! - 0.5, uvs![i * 2 + 1]! - 0.5) < 1e-4) pupils[side] = i;
      if (positions[i * 3 + 2]! > maxZ[side]!) (maxZ[side] = positions[i * 3 + 2]!), (front[side] = i);
    }
    expect(pupils).toEqual(front);

    // In the scene: the study at the pier's end, its viewpoint, and its plaque's Station (with captions in en, fr, de).
    const scene = json("scenes/main.scene.json").nodes as (Node & { overrides?: { component?: string; field?: string; value?: unknown }[] })[];
    const study = scene.find((n) => n.id === "c-study")!;
    expect(study.prefab).toBe(prefab);
    const at = study.overrides!.find((o) => o.field === "position")!.value as number[];
    expect(at[0]).toBeLessThan(-60); // the far (west) end of the pier
    expect(scene.find((n) => n.id === "c-station-4")?.parent).toBe("viewpoints");
    const station = scene.flatMap((n) => n.components ?? []).find((c) => c.type === "techdemo.Station" && c.data!.index === 4)!.data!;
    expect(station.view).toEqual({ $node: "c-station-4" });
    const en = parseStringTable(json("strings/tour.strings.json")).table.strings.map((e) => e.key);
    expect(en).toEqual(expect.arrayContaining([station.name, station.features]));
    for (const code of ["fr", "de"]) {
      const t = parseTranslation(json(`strings/tour.${code}.strings.json`)).translation.strings;
      expect(t[station.name as string]?.text, code).toBeTruthy();
      expect(t[station.features as string]?.text, code).toBeTruthy();
    }
  });

  it("loads the scene headless with no warning, the study's skin, eye and strand materials drawn", async () => {
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
    const engine = await Engine.create({ headless: true, project: project.settings });
    engines.push(engine);
    await SceneManager.load("scenes/main.scene.json");
    for (let i = 0; i < 10; i++) engine.step(1 / 60);
    const drawn = new Set(GameObject.findObjectsOfType(MeshRenderer).map((r) => bare(r.material)));
    for (const m of ["c_skin", "c_eye", "c_hair", "c_eyebrows", "c_eyelashes", "gallery_pom"]) expect(drawn.has(`materials/${m}.material.json`), m).toBe(true);
    const headlessLodNote = /asks for LOD levels, which only the editor generates and game builds bake/;
    expect(warn.mock.calls.map((c) => c.join(" ")).filter((m) => !headlessLodNote.test(m))).toEqual([]);
    expect(error.mock.calls.map((c) => c.join(" "))).toEqual([]);
  }, 60_000);
});

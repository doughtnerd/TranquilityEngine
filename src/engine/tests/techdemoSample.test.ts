// The tech demo sample, "Golden Hour Harbour" (docs/design/techdemo/plan.md §5.1; ADR 0031): its project settings and
// assets parse with no problems, its scene loads headless through the public API without a warning, every asset it
// references is in the project, its compressed models decode through the model importer, every art file is in
// LICENSES.md, and the folder stays under its size tripwire. M2/M3 (stations 2, 3, 5, 6, 11): every station's prefabs carry
// the components plan §2.2 lists, its materials parse and cover the physical layers the curio shop shows, and in the
// running scene the pinnace sails, the buoys float on their tethers, and F in the cargo yard throws a crate that knocks
// the ragdoll villager down, who gets up again.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Buoyancy, CameraShake, DecalProjector, Engine, GameObject, Input, InputContext, Light, LineRenderer, Ragdoll, ReflectionProbe, SceneManager, Terrain, TrailRenderer, WaterSurface, WaterWake } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseGraphics } from "../core/graphics";
import { settingsIssues } from "../core/settings";
import { collectAssetRefs } from "../scene/SceneLoader";
import { loadMeshes, meshTriangles } from "../scene/models";
import { parseSky } from "../sky/skyFormat";
import { decodeWaterDepthMap } from "../render/water/depthMap";
import { parseTerrain } from "../../plugins/terrain/runtime/format";
import { parseMaterial } from "../scene/material";
import { decodePng } from "../../plugins/terrain/runtime/png";
import { FreeFlyCamera } from "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";
import { PathSailer } from "../../../samples/techdemo/scripts/behaviors/PathSailer";
import "../../../samples/techdemo/scripts/behaviors/Glide";
import { CargoYard } from "../../../samples/techdemo/scripts/behaviors/CargoYard";
import "../../../samples/techdemo/scripts/behaviors/KnockSensor";
import "../../../samples/techdemo/scripts/behaviors/RopeLine";

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
/** The size tripwire (plan §4.5). Raise it with a reason in docs/design/techdemo/build-log.md (CLAUDE.md: gates are tripwires). */
const SIZE_LIMIT_MB = 60;
/** Code and text that need no licence entry (plan §5.1). */
const UNLICENSED = [/^scripts\//, /^ui\//, /^strings\//, /^tools\//, /^LICENSES\.md$/, /^README\.md$/, /^project\.json$/, /^sample\.json$/];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name.startsWith(".") || name === "node_modules") return [];
    return statSync(full).isDirectory() ? files(full) : [relative(SAMPLE, full).split(sep).join("/")];
  });
const json = (path: string) => JSON.parse(readFileSync(join(SAMPLE, path), "utf8"));
const dataUrl = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

type PrefabNode = { id: string; components?: { type: string; data?: Record<string, unknown> }[] };
/** A prefab's components by type, over all its nodes. */
function prefabComponents(path: string): Map<string, Record<string, unknown>[]> {
  const out = new Map<string, Record<string, unknown>[]>();
  for (const node of json(path).nodes as PrefabNode[]) for (const c of node.components ?? []) out.set(c.type, [...(out.get(c.type) ?? []), c.data ?? {}]);
  return out;
}
/** The material asset paths a prefab's renderers name. */
const prefabMaterials = (path: string): string[] =>
  [...(prefabComponents(path).get("engine.MeshRenderer") ?? [])].flatMap((d) => [d.material as string, ...((d.materials as string[]) ?? [])]).filter(Boolean).map((m) => m.replace(/^asset:/, ""));

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  Input.inject.releaseAll();
  vi.restoreAllMocks();
});

async function startScene(): Promise<Engine> {
  const project = await readProject(SAMPLE);
  Assets.clearSources();
  Assets.addSource(project.assets);
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  await SceneManager.load("scenes/main.scene.json");
  return engine;
}
const allOf = GameObject.findObjectsOfType.bind(GameObject);

describe("tech demo sample", () => {
  it("has project settings with the tiers of plan §3, Cinematic above Ultra, and no problems", () => {
    const project = json("project.json");
    expect(settingsIssues(project).problems).toEqual([]);
    const { graphics, problems } = parseGraphics(project.graphics);
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.name)).toEqual(["Low", "Medium", "High", "Ultra", "Cinematic"]);
    expect(graphics.defaultTier).toBe("Ultra");
    expect(graphics.platformDefaults).toEqual({ desktop: "Cinematic", web: "Ultra", mobile: "High" });
    const cinematic = graphics.tiers.find((t) => t.name === "Cinematic")!;
    expect([cinematic.renderScale, cinematic.shadowDistance, cinematic.ssgi, cinematic.ambientOcclusion]).toEqual([1.5, 250, "high", "ultra"]);
    expect(project.plugins.disabled).toEqual([]);
  });

  it("parses its sky, terrain and shore map with no problems", async () => {
    expect(parseSky(json("skies/golden-hour.sky.json")).problems).toEqual([]);
    const terrain = parseTerrain(json("terrain/bay.terrain.json"));
    expect(terrain.problems).toEqual([]);
    const height = await decodePng(new Uint8Array(readFileSync(join(SAMPLE, "terrain/bay.heightmap.png"))));
    expect([height.width, height.height, height.channels, height.depth]).toEqual([513, 513, 1, 16]);
    const splat = await decodePng(new Uint8Array(readFileSync(join(SAMPLE, "terrain/bay.splat.png"))));
    expect([splat.width, splat.channels, splat.depth]).toEqual([513, 4, 8]);
    const sea = json("scenes/main.scene.json").nodes.flatMap((n: { components?: { type: string; data: Record<string, unknown> }[] }) => n.components ?? []).find((c: { type: string }) => c.type === "engine.WaterSurface");
    const map = decodeWaterDepthMap(new Uint8Array(readFileSync(join(SAMPLE, "scenes/main.water/sea.waterdepth"))));
    expect([map.resolution, map.size]).toEqual([sea.data.shoreResolution, sea.data.size]);
  });

  it("loads its scene headless without a warning, and every asset it references is in the project", async () => {
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    const engine = await Engine.create({ headless: true, project: project.settings });
    engines.push(engine);
    await SceneManager.load("scenes/main.scene.json");
    for (let i = 0; i < 10; i++) engine.step(1 / 60);

    // The bay's shape (plan §2.1): the terrain's heights loaded, the beach at sea level, land east, the sea west.
    const terrain = GameObject.findObjectOfType(Terrain)!;
    expect(terrain.loaded).toBe(true);
    expect(Math.abs(terrain.heightAt(0, 0))).toBeLessThan(4);
    expect(terrain.heightAt(200, 0)).toBeGreaterThan(10);
    expect(terrain.heightAt(-300, 0)).toBeLessThan(-5);
    expect(terrain.heightAt(-120, 200)).toBeGreaterThan(30); // the north headland's clifftop meadow
    expect(GameObject.findObjectOfType(WaterSurface)!.sample(-300, 0).height).toBeLessThan(3);

    const missing = [...collectAssetRefs("scenes/main.scene.json")].filter((ref) => !Assets.has(ref.replace(/^asset:/, "").split("#")[0]!));
    expect(missing).toEqual([]);
    const settings = parseTerrain(json("terrain/bay.terrain.json")).settings;
    const terrainRefs = [settings.heightmap, ...settings.splat, ...settings.layers.flatMap((l) => [l.albedo, l.normal, l.mask])].filter(Boolean);
    expect(terrainRefs.filter((ref) => !Assets.has(ref.replace(/^asset:/, "")))).toEqual([]);
    // A headless World doesn't generate LOD levels (the editor does, game builds bake them): that note is expected.
    const headlessLodNote = /asks for LOD levels, which only the editor generates and game builds bake/;
    expect(warn.mock.calls.map((c) => c.join(" ")).filter((m) => !headlessLodNote.test(m))).toEqual([]);
    expect(error.mock.calls.map((c) => c.join(" "))).toEqual([]);
  });

  it("decodes every compressed model through the importer, with triangles and finite positions", async () => {
    const models = files(join(SAMPLE, "models")).filter((f) => f.endsWith(".glb"));
    expect(models.length).toBeGreaterThan(0);
    for (const path of models) {
      Assets.clearSources();
      Assets.addSource(Assets.fromObject({ [path]: dataUrl(new Uint8Array(readFileSync(join(SAMPLE, path)))), [`${path}.meta.json`]: json(`${path}.meta.json`) }));
      const meshes = await loadMeshes(`asset:${path}`);
      expect(meshes.length, path).toBeGreaterThan(0);
      for (const mesh of meshes) {
        const { vertices, indices } = meshTriangles(mesh);
        expect(indices.length, path).toBeGreaterThan(0);
        expect(Math.max(...indices.subarray(0, 3000)), path).toBeLessThan(vertices.length / 3);
        expect(vertices.every(Number.isFinite), path).toBe(true);
      }
    }
  }, 120_000);

  it("gives every M2/M3 station prefab the components plan §2.2 lists", () => {
    const has = (path: string, ...types: string[]) => {
      const c = prefabComponents(path);
      for (const t of types) expect(c.has(t), `${path} has ${t}`).toBe(true);
      return c;
    };
    // Station 2: boats with wakes and baked footprints, buoyancy, spray, disturbers; buoys on tethers.
    for (const ship of ["boats/dutch_ship_medium", "boats/ship_pinnace"]) {
      const c = has(`prefabs/${ship}.prefab.json`, "engine.Buoyancy", "engine.WaterWake", "engine.MeshRenderer", "engine.LODGroup");
      expect(c.get("engine.WaterWake")![0]!.footprint).toMatch(/^asset:textures\/generated\/.+_footprint\.png$/);
    }
    has("prefabs/boats/dutch_ship_medium.prefab.json", "engine.WaterDisturber");
    has("prefabs/boats/ship_pinnace.prefab.json", "techdemo.PathSailer", "engine.ParticleSystem");
    for (const buoy of ["ocean_buoy", "lateral_sea_marker"]) {
      const c = has(`prefabs/harbour/${buoy}.prefab.json`, "engine.RigidBody", "engine.Buoyancy", "engine.RopeJoint");
      expect(c.get("engine.Buoyancy")![0]!.mode).toBe("physics");
    }
    has("prefabs/harbour/gull.prefab.json", "engine.TrailRenderer", "techdemo.Glide");
    // Station 3: instanced pier sections, lanterns with clustered lights.
    for (const i of [1, 2, 3]) expect(String(prefabComponents(`prefabs/pier/pier_section_${i}.prefab.json`).get("engine.MeshRenderer")![0]!.mesh)).toMatch(/modular_wooden_pier\.glb#modular_wooden_pier_section_0\d$/);
    expect(has("prefabs/pier/pier_lantern.prefab.json", "engine.Light").get("engine.Light")![0]!.type).toBe("point");
    // Station 5: every 3D joint, the ragdoll, camera shake on impacts.
    expect(has("prefabs/yard/crane.prefab.json", "engine.HingeJoint", "engine.RopeJoint", "engine.LineRenderer").get("engine.HingeJoint")![0]!.useMotor).toBe(true);
    expect(has("prefabs/yard/gate.prefab.json", "engine.HingeJoint").get("engine.HingeJoint")![0]!.useSpring).toBe(true);
    has("prefabs/yard/shed.prefab.json", "engine.SliderJoint");
    has("prefabs/yard/fender.prefab.json", "engine.SpringJoint");
    expect(has("prefabs/yard/net_bag.prefab.json", "engine.BallJoint").get("engine.BallJoint")![0]!.useDrive).toBe(true);
    has("prefabs/yard/villager_ragdoll.prefab.json", "engine.Skeleton", "engine.Animator", "engine.Ragdoll", "engine.SkinnedMeshRenderer", "techdemo.KnockSensor");
    for (const crate of ["crate", "thrown_crate"]) expect(has(`prefabs/yard/${crate}.prefab.json`, "engine.RigidBody", "engine.BoxCollider", "engine.ShakeImpulseSource").get("engine.ShakeImpulseSource")![0]!.trigger).toBe("collision");
    // Stations 3 and 6: houses with lanterns and dirt decals, lamps, stalls; station 11: the gallery and its probe.
    for (const key of ["a", "b", "c", "d"]) has(`prefabs/village/house_${key}.prefab.json`, "engine.MeshRenderer", "engine.Light", "engine.DecalProjector");
    has("prefabs/village/street_lamp.prefab.json", "engine.Light");
    has("prefabs/village/curio_shop.prefab.json", "engine.ReflectionProbe", "engine.Light");
    const gallery = prefabMaterials("prefabs/village/curio_shop.prefab.json").map((m) => parseMaterial(json(m), m).settings);
    const layers = { clearcoat: false, sheen: false, transmission: false, iridescence: false, anisotropy: false };
    for (const g of gallery) {
      if (g.shader !== "physical") continue;
      for (const k of Object.keys(layers) as (keyof typeof layers)[]) if ((g[k] as number) > 0) layers[k] = true;
    }
    expect(layers).toEqual({ clearcoat: true, sheen: true, transmission: true, iridescence: true, anisotropy: true });
  });

  it("parses every material, input asset and the villager's graph, with every texture they name in the project", () => {
    const all = files(SAMPLE);
    const materials = all.filter((f) => f.endsWith(".material.json"));
    expect(materials.length).toBeGreaterThan(30);
    for (const m of materials) {
      const { settings, problems } = parseMaterial(json(m), m);
      expect(problems, m).toEqual([]);
      for (const tex of [settings.texture, settings.normalMap, settings.metalRoughMap, settings.occlusionMap].filter(Boolean)) expect(all, `${m}: ${tex}`).toContain(tex.replace(/^asset:/, ""));
    }
    expect(json("project.json").input.actionSets).toEqual(["input/techdemo.actions.json"]);
    const actions = json("input/techdemo.actions.json").actions.map((a: { name: string }) => a.name);
    for (const m of json("input/yard.input.json").mappings) expect(actions).toContain(m.action);
    const graph = json("graphs/villager.animgraph.json");
    expect(graph.format).toBe("myco.animgraph-source@1");
    expect(graph.nodes.map((n: { kind: string }) => n.kind)).toEqual(expect.arrayContaining(["physicalPose", "poseSnapshot", "physicsBlend", "stateMachine"]));
  });

  it("runs the village and harbour: clustered lights, decals, lines, a sailing pinnace and floating buoys", async () => {
    const engine = await startScene();
    for (let i = 0; i < 30; i++) engine.step(1 / 60);
    const lamps = allOf(Light).filter((l) => l.type === "point" || l.type === "spot");
    expect(lamps.length).toBeGreaterThanOrEqual(40);
    expect(allOf(DecalProjector).length).toBeGreaterThanOrEqual(40);
    expect(allOf(LineRenderer).length).toBeGreaterThanOrEqual(8);
    expect(allOf(TrailRenderer).length).toBe(4);
    expect(allOf(WaterWake).length).toBe(2);
    expect(allOf(ReflectionProbe).length).toBe(1);
    expect(allOf(InputContext).map((c) => c.context)).toContain("input/yard.input.json");
    expect(GameObject.findObjectOfType(FreeFlyCamera)!.node.getComponent(CameraShake)).not.toBeNull();

    const pinnace = GameObject.findObjectOfType(PathSailer)!;
    const from = pinnace.transform.worldPosition;
    for (let i = 0; i < 120; i++) engine.step(1 / 60);
    const to = pinnace.transform.worldPosition;
    expect(Math.hypot(to.x - from.x, to.z - from.z)).toBeGreaterThan(5);
    expect(Math.abs(to.y)).toBeLessThan(2);
    // The physics buoys float near the surface, held by their tethers.
    const floating = allOf(Buoyancy).filter((b) => b.mode === "physics");
    expect(floating.length).toBeGreaterThanOrEqual(9);
    for (const b of floating) expect(Math.abs(b.node.transform!.worldPosition.y), b.node.name).toBeLessThan(2.5);
  }, 120_000);

  it("throws a crate with F in the cargo yard, which knocks the ragdoll villager down; he gets up again", async () => {
    const engine = await startScene();
    const ragdoll = GameObject.findObjectOfType(Ragdoll)!;
    const villager = ragdoll.node.transform!.worldPosition;
    // Stand the free-fly camera in the yard, 6 m east of the villager, looking west at him.
    const fly = GameObject.findObjectOfType(FreeFlyCamera)!;
    fly.yaw = -90;
    fly.pitch = -2;
    fly.transform.position = [villager.x + 6, villager.y + 0.9, villager.z];
    for (let i = 0; i < 30; i++) engine.step(1 / 60);
    expect(ragdoll.mode).toBe("off");
    const yard = GameObject.findObjectOfType(CargoYard)!;
    const before = yard.node.children.filter((c) => c.name === "Thrown Crate").length;
    Input.inject.keyDown("f");
    engine.step(1 / 60);
    Input.inject.keyUp("f");
    engine.step(1 / 60);
    expect(yard.node.children.filter((c) => c.name === "Thrown Crate").length).toBe(before + 1);
    let knocked = false;
    for (let i = 0; i < 90 && !knocked; i++) {
      engine.step(1 / 60);
      knocked = ragdoll.mode === "ragdoll";
    }
    expect(knocked).toBe(true);
    for (let i = 0; i < 60 * 5; i++) engine.step(1 / 60);
    expect(ragdoll.mode).toBe("off");
  }, 120_000);

  it("lists every art file in LICENSES.md", () => {
    const licences = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
    const unlisted = files(SAMPLE).filter((f) => !UNLICENSED.some((r) => r.test(f)) && !licences.includes(`\`${f}\``));
    expect(unlisted).toEqual([]);
  });

  it(`stays under its ${SIZE_LIMIT_MB} MB size tripwire`, () => {
    const bytes = files(SAMPLE).reduce((sum, f) => sum + statSync(join(SAMPLE, f)).size, 0);
    expect(bytes / 2 ** 20).toBeLessThan(SIZE_LIMIT_MB);
  });
});

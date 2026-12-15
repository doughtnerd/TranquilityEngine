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
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Animator, Assets, Audio, AudioListener, AudioOccluder, AudioReverbZone, AudioZone, Buoyancy, CameraShake, DecalProjector, Engine, FogVolume, GameObject, Input, InputContext, Light, LightProbeVolume, LineRenderer, Locale, NavAgent, Navigation, ParticleSystem, Ragdoll, ReflectionProbe, SceneManager, SubtitleDisplay, Terrain, TrailRenderer, WaterSurface, WaterWake } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseGraphics } from "../core/graphics";
import { settingsIssues } from "../core/settings";
import { collectAssetRefs } from "../scene/SceneLoader";
import { loadMeshes, loadModel, meshTriangles } from "../scene/models";
import { parseSky } from "../sky/skyFormat";
import { decodeWaterDepthMap } from "../render/water/depthMap";
import { parseTerrain } from "../../plugins/terrain/runtime/format";
import { parseMaterial } from "../scene/material";
import { decodePng } from "../core/png";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import { parseAnimSource } from "../animation/animSource";
import type { BoneTrack } from "../animation/tracks";
import { parseAnimGraph } from "../animation/animGraph";
import { parseDialogue } from "../audio/dialogue/format";
import { parseLineTable } from "../audio/localisation/lines/format";
import { parseLineIndex } from "../audio/localisation/lines/lineIndex";
import { parseAudioProject } from "../audio/project/format";
import { parseStringTable } from "../localisation/strings/format";
import { parseTranslation } from "../localisation/strings/translation";
import { parseLanguages } from "../localisation/languages";
import { parseSubtitleSettings } from "../localisation/subtitleSettings";
import { parseNavigationSettings } from "../nav/settings";
import { releaseBakeCaches } from "../nav/bake";
import { parseIes } from "../render/lights/ies";
import { FreeFlyCamera } from "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";
import { PathSailer } from "../../../samples/techdemo/scripts/behaviors/PathSailer";
import "../../../samples/techdemo/scripts/behaviors/Glide";
import { CargoYard } from "../../../samples/techdemo/scripts/behaviors/CargoYard";
import "../../../samples/techdemo/scripts/behaviors/KnockSensor";
import "../../../samples/techdemo/scripts/behaviors/RopeLine";
import { Townsfolk } from "../../../samples/techdemo/scripts/behaviors/Townsfolk";
import { Barker } from "../../../samples/techdemo/scripts/behaviors/Barker";
import "../../../samples/techdemo/scripts/behaviors/Flicker";
// The arcade (M6) is in the scene too; its own tests are techdemoArcade.test.ts.
import "../../../samples/techdemo/scripts/behaviors/ArcadeCabinet";
import "../../../samples/techdemo/scripts/behaviors/ArcadeGull";
import "../../../samples/techdemo/scripts/behaviors/ArcadeFlicker";
import { TourGame } from "../../../samples/techdemo/scripts/behaviors/TourGame";
import "../../../samples/techdemo/scripts/systems/stations";
import "../../../samples/techdemo/scripts/systems/presentation";
import { serveSampleUI } from "./sampleUI";

// Every script the sample's scene names registers here (each milestone adds some).
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
/** The size tripwire (plan §4.5). Raise it with a reason in docs/design/techdemo/build-log.md (CLAUDE.md: gates are tripwires). */
const SIZE_LIMIT_MB = 60;
/** Code and text that need no licence entry (plan §5.1). */
const UNLICENSED = [/^scripts\//, /^ui\//, /^strings\//, /^tools\//, /^LICENSES\.md$/, /^README\.md$/, /^project\.json$/, /^audio\.json$/, /^sample\.json$/];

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
  serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  await SceneManager.load("scenes/main.scene.json");
  return engine;
}
/** Skip the title (M7a): free roam, optionally from a station's viewpoint, so the stations near it switch their heavy parts on. */
function explore(engine: Engine, station?: number): void {
  engine.step(1 / 60);
  const game = GameObject.findObjectOfType(TourGame)!;
  game.explore();
  if (station !== undefined) game.teleport(station);
}
const allOf = GameObject.findObjectsOfType.bind(GameObject);
afterAll(() => releaseBakeCaches());
/** Lets loads (the navmesh's bake file, the navigation and animation modules) finish between steps. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
    expect([cinematic.renderScale, cinematic.shadowDistance, cinematic.ssgi, cinematic.ambientOcclusion]).toEqual([1, 250, "high", "ultra"]);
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
    serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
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
  }, 60_000); // with the game UI mounted it takes a few seconds under load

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

  it("keys the townsfolk's pelvis around the Rigged Figure's imported root bone, so they walk on the ground", async () => {
    // The import folds the nodes above the root bone (Z_UP, Armature) into its rest, Y up: the clips' pelvis keys are
    // in that space, a little above or below the rest position (the bob), never in the file's Z-up frame.
    const path = "models/RiggedFigure.glb";
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ [path]: dataUrl(new Uint8Array(readFileSync(join(SAMPLE, path)))), [`${path}.meta.json`]: json(`${path}.meta.json`) }));
    const skeleton = (await loadModel(path)).animation!.skeleton!;
    const root = skeleton.bones.find((b) => b.name === "torso_joint_1")!;
    expect(root.parent).toBe(-1);
    expect(root.rest.position[1]).toBeGreaterThan(0.5); // the hips stand above the feet
    const clips = files(join(SAMPLE, "clips")).filter((f) => /^clips\/townsfolk_.+\.anim\.json$/.test(f));
    expect(clips.length).toBe(3);
    for (const clip of clips) {
      const track = parseAnimSource(json(clip), clip).value.tracks.find((t): t is BoneTrack => t.kind === "bone" && t.bone === "torso_joint_1");
      expect(track?.translation.length, clip).toBeGreaterThan(0);
      for (const [time, ...p] of track!.translation) expect(Math.hypot(...p.map((v, i) => v - root.rest.position[i]!)), `${clip} at ${time}`).toBeLessThan(0.05);
    }
  });

  it("turns every station plaque's +Z away from its viewpoint, so its world canvas reads the right way round", () => {
    // A world canvas reads from its node's −Z side (Unity's convention, uiWorldCanvas.ts).
    type SceneNode = { id: string; parent?: string; components?: { type: string; data: Record<string, unknown> }[] };
    const nodes = new Map((json("scenes/main.scene.json").nodes as SceneNode[]).map((n) => [n.id, n]));
    const rotate = ([x, y, z, w]: number[], v: number[]) => {
      const u = [y! * v[2]! - z! * v[1]!, z! * v[0]! - x! * v[2]!, x! * v[1]! - y! * v[0]!];
      const uu = [y! * u[2]! - z! * u[1]!, z! * u[0]! - x! * u[2]!, x! * u[1]! - y! * u[0]!];
      return v.map((c, i) => c + 2 * (w! * u[i]! + uu[i]!));
    };
    /** A node's world position and its +Z in world space, from the scene file's transforms (no scale on these chains). */
    const pose = (id: string): { at: number[]; forward: number[] } => {
      const node = nodes.get(id)!;
      const t = (node.components ?? []).find((c) => c.type === "engine.Transform")?.data ?? {};
      const p = (t.position as number[]) ?? [0, 0, 0], q = (t.rotation as number[]) ?? [0, 0, 0, 1];
      if (!node.parent) return { at: p, forward: rotate(q, [0, 0, 1]) };
      const parent = nodes.get(node.parent)!;
      const pt = (parent.components ?? []).find((c) => c.type === "engine.Transform")?.data ?? {};
      const pq = (pt.rotation as number[]) ?? [0, 0, 0, 1];
      const up = pose(node.parent);
      return { at: rotate(pq, p).map((v, i) => v + up.at[i]!), forward: rotate(pq, rotate(q, [0, 0, 1])) };
    };
    const stations = [...nodes.values()].filter((n) => n.components?.some((c) => c.type === "techdemo.Station"));
    expect(stations.length).toBeGreaterThanOrEqual(9);
    for (const station of stations) {
      const view = (station.components!.find((c) => c.type === "techdemo.Station")!.data.view as { $node: string }).$node;
      const plaque = pose(station.id), viewer = pose(view).at;
      const toViewer = viewer.map((v, i) => v - plaque.at[i]!);
      expect(plaque.forward.reduce((s, f, i) => s + f * toViewer[i]!, 0), station.id).toBeLessThan(0);
    }
  });

  it("roots the meadow's trees on their slopes: no side of a trunk's flare above the ground", async () => {
    const engine = await startScene();
    for (let i = 0; i < 10; i++) engine.step(1 / 60);
    const terrain = GameObject.findObjectOfType(Terrain)!;
    expect(terrain.loaded).toBe(true);
    type TreeNode = { id: string; parent?: string; overrides?: { field?: string; value?: number[] }[] };
    const trees = (json("scenes/main.scene.json").nodes as TreeNode[]).filter((n) => n.id.startsWith("tree-"));
    expect(trees.length).toBeGreaterThan(10);
    const RING = 0.45; // the trunk's flare radius per unit of scale (tools/scene.mjs)
    for (const tree of trees) {
      expect(tree.parent).toBe("meadow"); // an untransformed group
      const [x, y, z] = tree.overrides!.find((o) => o.field === "position")!.value!;
      const scale = tree.overrides!.find((o) => o.field === "scale")!.value![0]!;
      const r = RING * scale;
      const ring = Array.from({ length: 12 }, (_, k) => terrain.heightAt(x! + r * Math.cos((k * Math.PI) / 6), z! + r * Math.sin((k * Math.PI) / 6)));
      const centre = terrain.heightAt(x!, z!);
      const h = 0.5, slope = Math.hypot(terrain.heightAt(x! + h, z!) - terrain.heightAt(x! - h, z!), terrain.heightAt(x!, z! + h) - terrain.heightAt(x!, z! - h)) / (2 * h);
      expect(y!, `${tree.id}: pivot at or below the lowest ground under its flare`).toBeLessThanOrEqual(Math.min(...ring));
      expect(y!, `${tree.id}: not buried`).toBeGreaterThanOrEqual(centre - 0.6 - r * slope);
    }
  }, 60_000);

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
    expect(json("project.json").input.actionSets).toEqual(expect.arrayContaining(["input/techdemo.actions.json", "input/tour.actions.json", "input/arcade.actions.json", "input/office.actions.json"]));
    const actions = json("input/techdemo.actions.json").actions.map((a: { name: string }) => a.name);
    for (const m of json("input/yard.input.json").mappings) expect(actions).toContain(m.action);
    const graph = json("graphs/villager.animgraph.json");
    expect(graph.format).toBe("myco.animgraph-source@1");
    expect(graph.nodes.map((n: { kind: string }) => n.kind)).toEqual(expect.arrayContaining(["physicalPose", "poseSnapshot", "physicsBlend", "stateMachine"]));
  });

  it("runs the village and harbour: clustered lights, decals, lines, a sailing pinnace and floating buoys", async () => {
    const engine = await startScene();
    explore(engine);
    for (let i = 0; i < 30; i++) engine.step(1 / 60);
    const lamps = allOf(Light).filter((l) => l.type === "point" || l.type === "spot");
    expect(lamps.length).toBeGreaterThanOrEqual(40);
    expect(allOf(DecalProjector).length).toBeGreaterThanOrEqual(40);
    expect(allOf(LineRenderer).length).toBeGreaterThanOrEqual(8);
    expect(allOf(TrailRenderer).length).toBe(4);
    expect(allOf(WaterWake).length).toBe(4); // the pinnace, the Dutch ship and the two regatta sailboats (M7b)
    expect(allOf(ReflectionProbe).length).toBe(2); // the harbour's and the tavern's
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
    explore(engine);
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

  it("gives the M4 market life prefabs the components plan §2.2 lists (station 6)", () => {
    const has = (path: string, ...types: string[]) => {
      const c = prefabComponents(path);
      for (const t of types) expect(c.has(t), `${path} has ${t}`).toBe(true);
      return c;
    };
    // Townsfolk: the Rigged Figure with an Animator graph (look-at bound to a node), on the navmesh, with a voice.
    const walker = has("prefabs/life/townsfolk.prefab.json", "engine.Skeleton", "engine.Animator", "engine.SkinnedMeshRenderer", "engine.NavAgent", "engine.AudioSpeaker", "techdemo.Townsfolk", "techdemo.Barker");
    expect(walker.get("engine.Animator")![0]).toMatchObject({ graph: "asset:graphs/townsfolk.animgraph.json", ikTargets: ["look"] });
    expect(walker.get("engine.NavAgent")![0]!.agentType).toBe("villager");
    has("prefabs/life/vendor.prefab.json", "engine.Animator", "engine.AudioSpeaker", "techdemo.Barker");
    // Particles: ice mist and feathers at the fish stall, the brazier's fire with its light and crackle, chimney smoke.
    const effects = (path: string) => prefabComponents(path).get("engine.ParticleSystem")!.map((d) => d.effect);
    expect(effects("prefabs/life/fish_stall.prefab.json")).toEqual(["asset:effects/ice_mist.particles.json", "asset:effects/gull_feathers.particles.json"]);
    const brazier = has("prefabs/life/brazier.prefab.json", "engine.ParticleSystem", "engine.Light", "engine.AudioSource", "engine.NavObstacle", "engine.BoxCollider", "techdemo.Flicker");
    expect(brazier.get("engine.AudioSource")![0]).toMatchObject({ spatial: true, loop: true });
    expect(effects("prefabs/life/chimney_smoke.prefab.json")).toEqual(["asset:effects/chimney_smoke.particles.json"]);
  });

  it("parses its effects, clips, graphs, barks, string tables and M4 settings with no problems; every bark has a voice and subtitles in en, fr and de", () => {
    const all = files(SAMPLE);
    for (const f of all.filter((x) => x.endsWith(".particles.json"))) expect(parseParticleGraph(json(f), f).problems, f).toEqual([]);
    const smoke = json("effects/chimney_smoke.particles.json");
    expect(smoke.settings.effectType).toBe("builtin:effecttype/ambient");
    expect(smoke.systems[0].output.settings.resolution).toBe("half");
    expect(smoke.systems[0].extraOutputs.map((o: { type: string }) => o.type)).toEqual(["volumetricFog"]);
    const sparks = json("effects/brazier_fire.particles.json").systems.find((s: { name: string }) => s.name === "Sparks");
    expect(sparks.update.blocks.map((b: { type: string }) => b.type)).toContain("update.collisionColliders");
    expect(sparks.extraOutputs.map((o: { type: string }) => o.type)).toEqual(["trail"]);
    for (const f of all.filter((x) => x.endsWith(".anim.json"))) expect(parseAnimSource(json(f), f).problems, f).toEqual([]);
    for (const f of all.filter((x) => x.endsWith(".animgraph.json"))) expect(parseAnimGraph(json(f), f).problems, f).toEqual([]);
    const graph = json("graphs/townsfolk.animgraph.json");
    expect(graph.nodes.map((nd: { kind: string }) => nd.kind)).toEqual(expect.arrayContaining(["blendSpace1D", "stateMachine", "lookAt"]));
    for (const clip of graph.nodes.flatMap((nd: { params?: { clip?: string } }) => (nd.params?.clip ? [nd.params.clip.replace(/^asset:/, "")] : []))) expect(all).toContain(clip);

    const project = json("project.json");
    expect(parseNavigationSettings(project.navigation).problems).toEqual([]);
    expect(parseLanguages(project.languages).languages.list.map((l) => l.code)).toEqual(["en", "fr", "de"]);
    expect(parseLanguages(project.languages).problems).toEqual([]);
    expect(parseSubtitleSettings(project.subtitles).problems).toEqual([]);
    const audio = parseAudioProject(json("audio.json"));
    expect(audio.problems).toEqual([]);
    expect(audio.project.buses.map((b) => b.name)).toEqual(expect.arrayContaining(["Master", "Music", "Ambience", "SFX", "Voice"]));

    // Barks: the index names the line table and the dialogue; every dialogue line exists; every line has its voice.
    const index = parseLineIndex(json("audio/lines/index.json"));
    expect(index.problems).toEqual([]);
    const lines = new Set<string>();
    for (const t of index.index.tables) {
      const { table, problems } = parseLineTable(json(t), t);
      expect(problems, t).toEqual([]);
      for (const l of table.lines) {
        lines.add(l.key);
        expect(all, l.key).toContain(`audio/vo/en/${table.folder}/${l.key}.wav`);
      }
    }
    for (const d of index.index.dialogue) {
      const { dialogue, problems } = parseDialogue(json(d), d);
      expect(problems, d).toEqual([]);
      for (const e of dialogue.events) for (const p of e.paths) for (const l of p.lines) expect(lines.has(l.key), `${e.name}: ${l.key}`).toBe(true);
    }
    // Every string table's keys are translated into French and German (the captions and the subtitles).
    const tables = all.filter((f) => /^strings\/[^.]+\.strings\.json$/.test(f));
    expect(tables).toEqual(expect.arrayContaining(["strings/barks.strings.json", "strings/stations.strings.json"]));
    const keys = new Set<string>();
    for (const t of tables) {
      const { table, problems } = parseStringTable(json(t), t);
      expect(problems, t).toEqual([]);
      for (const code of ["fr", "de"]) {
        const path = t.replace(/\.strings\.json$/, `.${code}.strings.json`);
        const { translation, problems: tp } = parseTranslation(json(path), path);
        expect(tp, path).toEqual([]);
        expect(table.strings.filter((e) => !translation.strings[e.key]?.text).map((e) => e.key), path).toEqual([]);
      }
      for (const e of table.strings) keys.add(e.key);
    }
    for (const key of lines) expect(keys.has(key), key).toBe(true);
    for (const s of Object.values(project.subtitles.speakers) as { name: string }[]) expect(keys.has(s.name), s.name).toBe(true);
  });

  it("brings the market square to life headless: smoke on the chimneys, townsfolk walking the baked navmesh, barks subtitled in three languages", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {}); // the navigation runtime's route reports
    const engine = await startScene();
    explore(engine, 6); // the vendors and the fiddler are heavy parts of stations 6 and 7: on near them
    for (let i = 0; i < 20; i++) {
      await settle();
      engine.step(1 / 60);
    }
    expect(allOf(ParticleSystem).filter((p) => p.effect.replace(/^asset:/, "") === "effects/chimney_smoke.particles.json").length).toBeGreaterThanOrEqual(8);
    expect(allOf(AudioZone).map((z) => z.sound.replace(/^asset:/, ""))).toContain("audio/market/crowd_murmur.wav");
    expect(allOf(SubtitleDisplay).length).toBe(1);
    const camera = GameObject.findObjectOfType(AudioListener)!.node;
    expect(camera.getComponent(FreeFlyCamera)).not.toBeNull();
    // The look-at goal of every townsfolk follows the camera (an instance override reaching a scene node).
    const figures = allOf(Animator).filter((a) => a.graph.replace(/^asset:/, "") === "graphs/townsfolk.animgraph.json");
    expect(figures.length).toBe(11); // ten on the square, and the tavern's fiddler
    for (const a of figures) expect(a.ikTargetNodes[0], a.node.name).toBe(camera);

    // The walkers stroll between the stops on the square's navmesh, and the graph leaves Idle for Move.
    expect(Navigation.loadedChunks.length).toBe(1);
    const walkers = allOf(Townsfolk).map((t) => ({ agent: t.node.getComponent(NavAgent)!, animator: t.node.getComponent(Animator)!, from: t.transform.worldPosition, moved: 0, states: new Set<string>() }));
    expect(walkers.length).toBe(8);
    for (let i = 0; i < 60 * 20; i++) {
      if (i % 4 === 0) await settle();
      engine.step(1 / 60);
      if (i % 15) continue;
      for (const w of walkers) {
        const p = w.agent.transform.worldPosition;
        w.moved = Math.max(w.moved, Math.hypot(p.x - w.from.x, p.z - w.from.z));
        w.states.add(w.animator.state().name);
        expect(Math.abs(p.y - w.from.y), w.agent.node.name).toBeLessThan(0.6); // on the paving, not sinking or floating off
      }
    }
    const report = walkers.map((w) => ({ name: w.agent.node.name, moved: +w.moved.toFixed(1), state: w.agent.pathState, states: [...w.states] }));
    expect(report.filter((r) => r.moved > 3).length, JSON.stringify(report)).toBeGreaterThanOrEqual(6);
    expect(report.filter((r) => r.state === "failed"), JSON.stringify(report)).toEqual([]);
    expect(report.some((r) => r.states.includes("Move")), JSON.stringify(report)).toBe(true);

    // A vendor's call: a line picked by topic, its subtitle in the player's language.
    const vendor = allOf(Barker).find((b) => b.event === "market.vendor" && b.topic === "fish")!;
    const line = Audio.say("market.vendor", { node: vendor.node, args: { topic: "fish" } });
    expect(line.key).toMatch(/^bark\.fish\.\d$/);
    expect(line.speaker).toBe("maud");
    const english = line.text;
    expect(english).toMatch(/[A-Za-z]/);
    await Locale.setLanguage("fr");
    expect(line.text).not.toBe(english);
    await Locale.setLanguage("de");
    expect(line.text).not.toBe(english);
    await Locale.setLanguage("en");
  }, 240_000);

  it("gives the M5 tavern prefabs probes, area, IES and point lights, fog shafts, occluding walls and a reverb zone, all ready for the lightmap bake (station 7)", () => {
    const tavern = prefabComponents("prefabs/tavern/tavern.prefab.json");
    expect(tavern.get("engine.LightProbeVolume")).toEqual([expect.objectContaining({ refresh: "baked", bakedData: "asset:scenes/main.probes/probes.lpv", spacing: 1 })]);
    expect(tavern.get("engine.ReflectionProbe")).toEqual([expect.objectContaining({ refresh: "baked", bakedMap: "asset:scenes/main.probes/tavern.env", boxProjection: true })]); // ADR 0697: no capture on load or a tier switch
    expect(tavern.get("engine.AudioReverbZone")).toEqual([expect.objectContaining({ preset: "room" })]);
    expect(tavern.get("engine.AudioZone")![0]).toMatchObject({ heard: "inside" });
    const lights = tavern.get("engine.Light")!;
    expect(lights.filter((l) => l.type === "area").length).toBe(3);
    expect(lights.filter((l) => l.type === "spot" && l.iesProfile === "asset:lights/tavern_bar.ies").length).toBe(1);
    expect(tavern.get("engine.FogVolume")!.length).toBeGreaterThanOrEqual(4);
    // Walls and windows block sound: each occluder has its collider on the occlusion layer.
    const occluders = tavern.get("engine.AudioOccluder")!;
    expect(occluders.length).toBeGreaterThanOrEqual(12);
    expect(occluders.filter((o) => o.material === "glass").length).toBe(3);
    expect(tavern.get("engine.BoxCollider")!.filter((c) => c.layer === "Walls").length).toBe(occluders.length);
    expect(json("audio.json").settings.occlusion.layers).toEqual(["Walls"]);
    // Lightmap-ready: the static meshes contribute to GI, every light is mixed or baked, the floor is polished.
    expect(tavern.get("engine.MeshRenderer")!.filter((m) => m.contributeGI === true).length).toBeGreaterThanOrEqual(80);
    const candle = prefabComponents("prefabs/tavern/candle.prefab.json");
    const lantern = prefabComponents("prefabs/tavern/lantern.prefab.json");
    for (const l of [...lights, ...candle.get("engine.Light")!, ...lantern.get("engine.Light")!]) expect(["mixed", "baked"]).toContain(l.bakeMode);
    expect(candle.has("techdemo.Flicker")).toBe(true);
    expect(json("materials/tavern_floor.material.json")).toMatchObject({ roughness: 0.3, clearcoat: 0.75 });
    // Diegetic music: the fiddler plays the jig from where he stands.
    const fiddler = prefabComponents("prefabs/tavern/fiddler.prefab.json");
    expect(fiddler.get("engine.AudioSource")![0]).toMatchObject({ clip: "asset:audio/tavern/fiddle_jig.wav", spatial: true, loop: true, output: "Music" });
    expect(fiddler.has("engine.Animator")).toBe(true);
    // The IES profile parses, and the sun's bounce goes into the bake.
    const ies = parseIes(readFileSync(join(SAMPLE, "lights/tavern_bar.ies"), "utf8"), "lights/tavern_bar.ies");
    expect(ies.problems).toEqual([]);
    expect(ies.maxCandela).toBeGreaterThan(0);
    const sun = (json("scenes/main.scene.json").nodes as PrefabNode[]).find((nd) => nd.id === "sun")!.components!.find((c) => c.type === "engine.Light")!;
    expect(sun.data!.bakeMode).toBe("mixed");
  });

  it("lights the tavern headless: its probes, area and IES lights, candles, lanterns, fog shafts and sound zones load with the scene", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const engine = await startScene();
    for (let i = 0; i < 10; i++) {
      await settle();
      engine.step(1 / 60);
    }
    expect(allOf(LightProbeVolume).length).toBe(1);
    // ADR 0697: both probes use their baked maps, which are in the project.
    expect(allOf(ReflectionProbe).every((p) => p.boxProjection && p.refresh === "baked" && Assets.has(p.bakedMap.replace(/^asset:/, "")))).toBe(true);
    const lights = allOf(Light);
    expect(lights.filter((l) => l.type === "area").length).toBe(4); // the tavern's three and station 4's fill (M9)
    expect(lights.filter((l) => l.type === "spot" && l.iesProfile.replace(/^asset:/, "") === "lights/tavern_bar.ies").length).toBe(1);
    // Seven candles flicker round their authored brightness; four lanterns hold steady.
    const candles = lights.filter((l) => l.node.name === "Candlelight");
    expect(candles.length).toBe(7);
    const before = candles.map((l) => l.intensity);
    for (let i = 0; i < 5; i++) engine.step(1 / 60);
    expect(candles.some((l, i) => l.intensity !== before[i])).toBe(true);
    expect(lights.filter((l) => l.node.name === "Lamplight").length).toBe(4);
    expect(allOf(FogVolume).length).toBeGreaterThanOrEqual(4);
    expect(allOf(AudioReverbZone).map((z) => z.preset)).toContain("room");
    expect(allOf(AudioOccluder).length).toBeGreaterThanOrEqual(12);
  }, 240_000);

  it("lists every art file in LICENSES.md", () => {
    const licences = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
    const unlisted = files(SAMPLE).filter((f) => !UNLICENSED.some((r) => r.test(f)) && !licences.includes(`\`${f}\``));
    expect(unlisted).toEqual([]);
  });

  it("credits every third-party source of LICENSES.md in CREDITS.md, the CC BY Rigged Figure first", () => {
    const licences = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
    const credits = readFileSync(join(SAMPLE, "CREDITS.md"), "utf8");
    const attribution = credits.slice(credits.indexOf("## Attribution required"), credits.indexOf("## CC0"));
    expect(attribution).toMatch(/Rigged Figure.*Cesium.*CC BY 4\.0/s);
    expect(attribution).toContain("`models/RiggedFigure.glb`");
    const sources = new Set([...licences.matchAll(/^\| `[^`]+` \| \[([^\]]+)\]\(/gm)].map((m) => m[1]!));
    expect(sources.size).toBeGreaterThan(0);
    for (const title of sources) expect(credits, title).toContain(title);
    for (const name of ["MakeHuman", "Poly Haven", "ambientCG"]) expect(credits, name).toContain(name);
  });

  it(`stays under its ${SIZE_LIMIT_MB} MB size tripwire`, () => {
    const bytes = files(SAMPLE).reduce((sum, f) => sum + statSync(join(SAMPLE, f)).size, 0);
    expect(bytes / 2 ** 20).toBeLessThan(SIZE_LIMIT_MB);
  });
});

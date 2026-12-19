// The night city benchmark sample (ADR 0780 §3.1; ADR 0031): its settings and assets parse with no problems, its
// scene loads headless through the public API without a warning and with every asset it names, it holds the content
// the ADR's table asks for (lights, shadowed spots, signs, walkers, fog volumes, probes, the bench path), its walkers
// and animated signs follow the city's clock (so a benchmark that steps the clock by frame sees the same frames at
// any frame rate), every art file is in LICENSES.md, and the folder stays under its size tripwire.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Crowd, DecalProjector, Engine, Graphics, FogVolume, GameObject, Light, LODGroup, MeshRenderer, PlanarReflectionProbe, ReflectionProbe, SceneManager, SkinnedMeshRenderer } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseGraphics } from "../core/graphics";
import { settingsIssues } from "../core/settings";
import { collectAssetRefs } from "../scene/SceneLoader";
import { parseMaterial } from "../scene/material";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import { parseAnimSource } from "../animation/animSource";
import { parseAnimGraph } from "../animation/animGraph";
import { parseSky } from "../sky/skyFormat";
import { cityClock } from "../../../samples/nightcity/scripts/cityClock";
import { SidewalkWalker } from "../../../samples/nightcity/scripts/behaviors/SidewalkWalker";
import { NeonSign } from "../../../samples/nightcity/scripts/behaviors/NeonSign";
import { FanLight } from "../../../samples/nightcity/scripts/behaviors/FanLight";
import { NON_SIGN_EMISSIVE } from "../../../samples/nightcity/scripts/bench/FeatureStation";
import { readBenchFlags } from "../../../samples/nightcity/scripts/bench/benchFlags";
import { applyContentFlags } from "../../../samples/nightcity/scripts/bench/benchCamera";
import { densityFor, findCrowdSwitch, setCrowdMode } from "../../../samples/nightcity/scripts/bench/crowdReport";
import { parseCrowdSet } from "../../plugins/crowds/runtime/format";
import { buildLaneGraph } from "../../plugins/crowds/runtime/lanes";
import { CROWD_LANES_FORMAT, LANE_FLAGS, type CrowdLanesAsset } from "../../plugins/crowds/runtime/types";

// Every script the sample's scene names registers here.
import.meta.glob("../../../samples/nightcity/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/nightcity", import.meta.url));
/** The size tripwire. Raise it with a reason in the sample's README (CLAUDE.md: gates are tripwires). */
const SIZE_LIMIT_MB = 280;
/** Code and text that need no licence entry. */
const UNLICENSED = [/^scripts\//, /^tools\//, /^LICENSES\.md$/, /^CREDITS\.md$/, /^README\.md$/, /^project\.json$/, /^sample\.json$/];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name.startsWith(".") || name === "node_modules") return [];
    return statSync(full).isDirectory() ? files(full) : [relative(SAMPLE, full).split(sep).join("/")];
  });
const json = (path: string) => JSON.parse(readFileSync(join(SAMPLE, path), "utf8"));

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  cityClock.fixedStep = 0;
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

/** Where a walker should be on its loop at the city clock's time (the loop's formula, independent of the script). */
function expectedPlace(w: SidewalkWalker): [number, number] {
  const h = w.half, perimeter = 8 * h;
  let s = (w.phase + w.speed * cityClock.time) % perimeter;
  if (w.clockwise) s = perimeter - s;
  const side = Math.min(3, Math.floor(s / (2 * h)));
  const u = s - side * 2 * h - h;
  const [x, z] = [[u, -h], [h, u], [-u, h], [-h, -u]][side]!;
  return [w.centerX + x!, w.centerZ + z!];
}

/** Whether a binary glTF's first UV set reaches outside 0–1 on any mesh (so its textures must repeat). */
function glbUvsLeaveOneTile(path: string): boolean {
  const b = readFileSync(join(SAMPLE, path));
  const length = b.readUInt32LE(12);
  const gltf = JSON.parse(b.subarray(20, 20 + length).toString("utf8"));
  const bin = b.subarray(20 + length + 8);
  for (const mesh of gltf.meshes)
    for (const prim of mesh.primitives) {
      const index = prim.attributes.TEXCOORD_0;
      if (index === undefined) continue;
      const a = gltf.accessors[index], view = gltf.bufferViews[a.bufferView];
      const start = bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const uv = new Float32Array(bin.buffer.slice(start, start + a.count * 8));
      if (uv.some((x) => x < -1e-4 || x > 1 + 1e-4)) return true;
    }
  return false;
}

describe("night city sample", () => {
  it("has project settings with the engine's four tiers, Ultra by default, and no problems", () => {
    const project = json("project.json");
    expect(settingsIssues(project).problems).toEqual([]);
    const { graphics, problems } = parseGraphics(project.graphics);
    expect(problems).toEqual([]);
    expect(graphics.tiers.map((t) => t.name)).toEqual(["Low", "Medium", "High", "Ultra"]);
    expect(graphics.defaultTier).toBe("Ultra");
    // ADR 0782 §9 and 0783 §9: the tiers' virtual shadows and many lights (a tier without them reads them off).
    expect(graphics.tiers.map((t) => t.virtualShadows)).toEqual([false, true, true, true]);
    expect(graphics.tiers.map((t) => t.manyLights)).toEqual(["off", "off", "medium", "high"]);
    // ADR 0784 §9: GI and traced reflections per tier (the bench's GI station turns them off with the public switches).
    expect(graphics.tiers.map((t) => t.globalIllumination)).toEqual(["off", "low", "medium", "high"]);
    expect(graphics.tiers.map((t) => t.tracedReflections)).toEqual(["off", "off", "medium", "high"]);
  });

  it("parses its sky, materials, rain, clips and graph with no problems", () => {
    const all = files(SAMPLE);
    expect(parseSky(json("skies/night-city.sky.json")).problems).toEqual([]);
    const materials = all.filter((f) => f.endsWith(".material.json"));
    expect(materials.length).toBeGreaterThan(50);
    for (const f of materials) expect(parseMaterial(json(f), f).problems, f).toEqual([]);
    for (const f of all.filter((x) => x.endsWith(".particles.json"))) expect(parseParticleGraph(json(f), f).problems, f).toEqual([]);
    for (const f of all.filter((x) => x.endsWith(".anim.json"))) expect(parseAnimSource(json(f), f).problems, f).toEqual([]);
    for (const f of all.filter((x) => x.endsWith(".animgraph.json"))) expect(parseAnimGraph(json(f), f).problems, f).toEqual([]);
    // The GI station's signs view (ADR 0784 §12, station 8) darkens every emissive material but the signs': its list names
    // real emissive materials, and every emissive material it leaves lit is a sign's (neon, acrylic, hologram, ad panel).
    const darkened = NON_SIGN_EMISSIVE.map((p) => p.replace("asset:", ""));
    for (const f of darkened) expect(parseMaterial(json(f), f).settings.emission, f).toBeTruthy();
    const lit = materials.filter((f) => !darkened.includes(f) && json(f).emission !== undefined);
    expect(lit.filter((f) => !/\/(sign_|acrylic_|holo_|ad_panel)/.test(f))).toEqual([]);
    // The wet street: smooth where the puddles are (the roughness map), with SSR on the camera.
    const asphalt = parseMaterial(json("materials/asphalt_wet.material.json"), "asphalt").settings;
    expect(asphalt.metalRoughMap).toBe("asset:textures/asphalt_wet_arm.jpg");
    const camera = json("scenes/main.scene.json").nodes.find((n: { id: string }) => n.id === "camera");
    expect(camera.components.find((c: { type: string }) => c.type === "engine.PostProcessing").data).toMatchObject({ screenSpaceReflections: true, screenSpaceGI: true, bloom: true });
  });

  it("loads its scene headless without a warning, with every asset it references, and the content ADR 0780 §3.1 asks for", async () => {
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    const engine = await startScene();
    // Let the asynchronous loads (models, clips, graphs) finish between steps, so their warnings land here.
    for (let i = 0; i < 10; i++) {
      engine.step(1 / 60);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const missing = [...collectAssetRefs("scenes/main.scene.json")].filter((ref) => !Assets.has(ref.replace(/^asset:/, "").split("#")[0]!));
    expect(missing).toEqual([]);
    // A headless World doesn't generate LOD levels or build cluster meshes (the editor does, game builds bake them): those notes are expected.
    const headlessLodNote = /asks for (LOD levels, which only the editor generates|cluster meshes, which only the editor builds) and game builds bake/;
    expect(warn.mock.calls.map((c) => c.join(" ")).filter((m) => !headlessLodNote.test(m))).toEqual([]);
    expect(error.mock.calls.map((c) => c.join(" "))).toEqual([]);

    const lights = allOf(Light);
    const points = lights.filter((l) => l.type === "point"), spots = lights.filter((l) => l.type === "spot");
    expect(points.length).toBe(400);
    expect(points.every((l) => !l.castShadows && l.range > 0)).toBe(true);
    // 120 headlights and downlights, and ADR 0785's 8 ceiling-fan lights (their cookie turned by FanLight).
    expect(spots.filter((l) => !l.castShadows).length).toBe(128);
    expect(spots.filter((l) => l.castShadows).length).toBe(16);
    expect(spots.every((l) => l.range > 0)).toBe(true);
    const moon = lights.filter((l) => l.type === "directional");
    expect(moon.map((l) => [l.sun, l.castShadows])).toEqual([[false, true]]); // not the sky's sun: that would put a daytime sun where the moonlight comes from

    const signs = allOf(NeonSign);
    expect(signs.length).toBe(100); // a third of the 300 signs
    expect(new Set(signs.map((s) => s.mode))).toEqual(new Set(["flicker", "pulse", "cycle"]));
    expect(allOf(SkinnedMeshRenderer).length).toBe(250);
    expect(allOf(SidewalkWalker).length).toBe(250);
    expect(allOf(FogVolume).length).toBeGreaterThanOrEqual(40);
    expect(allOf(ReflectionProbe).length).toBeGreaterThanOrEqual(16);
    // ADR 0785 §8: cookies on the 16 floodlights and the 8 fan lights, tube lights in 24 signs, planar probes on 4 shop
    // windows of the wet avenue and a mirror on the sign wall's street, and 24 manhole decals with normal maps.
    expect([...new Set(spots.filter((l) => l.castShadows).map((l) => l.cookie))]).toEqual(["textures/cookies/floodlight_grille.png"]);
    const fans = allOf(FanLight);
    expect(fans.length).toBe(8);
    expect(fans.every((f) => f.node.getComponent(Light)?.cookie === "textures/cookies/fan_blades.png")).toBe(true);
    const tubes = lights.filter((l) => l.type === "area");
    expect(tubes.length).toBe(24);
    expect(tubes.every((l) => l.areaShape === "tube" && l.width > l.height)).toBe(true);
    const mirrors = allOf(PlanarReflectionProbe);
    expect(mirrors.map((p) => p.node.name).sort()).toEqual(["Shop Window Probe", "Shop Window Probe", "Shop Window Probe", "Shop Window Probe", "Station 8 Mirror"]);
    const manholes = allOf(DecalProjector);
    expect(manholes.length).toBe(24);
    expect(manholes.every((d) => d.blend === "alpha" && d.normalMap.endsWith("textures/decals/manhole_normal.png"))).toBe(true);
    const renderers = allOf(MeshRenderer);
    // ~600 buildings (+ crowns, storefronts) and ~6,000 props of several parts each: thousands of renderers drawing few meshes.
    expect(renderers.filter((r) => r.mesh.includes("models/building_")).length).toBeGreaterThan(600);
    expect(allOf(LODGroup).length).toBeGreaterThan(5500);
    expect(new Set(renderers.map((r) => `${r.mesh}|${r.material}`)).size).toBeLessThan(400);

    // The benchmark's path and poses: waypoints in order, then the fixed poses.
    const named = (name: string) => SceneManager.activeScene!.children.find((n) => n.name === name)!;
    const path = named("BenchPath");
    expect(path.children.length).toBeGreaterThanOrEqual(12);
    expect(path.children.map((c) => c.name)).toEqual([...path.children.map((c) => c.name)].sort());
    expect(named("BenchPoses").children.length).toBe(8);
    // The shadow and many-lights stations' views (ADR 0782 §10, 0783 §11), a pose or two each, and the 1,000-light avenue,
    // inactive (so uncounted above) until the many-lights station's avenue view.
    const stations = named("BenchStations").children;
    // ADR 0786 §4.10: the crowd station's own views (pose 3 in the crowd, the plaza from above; its street walk is "walk").
    expect(stations.map((s) => s.name)).toEqual(["plaza", "walk", "car", "turn", "cut", "moon", "spots", "neon", "avenue", "fog", "signs", "wet", "garage", "crowd", "overhead"]);
    expect(stations.every((s) => s.children.length >= 1 && s.children.length <= 2)).toBe(true);
    const avenue = named("Light Avenue");
    expect(avenue.active).toBe(false);
    expect(avenue.children.length).toBe(1000);
    expect(avenue.children.every((c) => c.getComponent(Light)?.type === "point")).toBe(true);
    // The GI station's garage (ADR 0784 §12, station 15): inactive until its view, a door the station raises, a light
    // inside, and the 40 cars it drives past.
    const garage = named("GI Garage");
    expect(garage.active).toBe(false);
    expect(garage.children.filter((c) => c.name === "GI Car").length).toBe(40);
    expect(garage.children.some((c) => c.name === "Garage Door" && !!c.getComponent(MeshRenderer))).toBe(true);
    expect(garage.children.some((c) => c.getComponent(Light)?.type === "point")).toBe(true);
    expect(named("Main Camera")).toBeTruthy();
  }, 120_000);

  it("moves walkers and animates signs by the city's clock, so a fixed step shows the same frame at any frame rate", async () => {
    const engine = await startScene();
    cityClock.fixedStep = 1 / 60;
    for (let i = 0; i < 90; i++) engine.step(i % 2 ? 1 / 30 : 1 / 144); // an uneven frame rate
    expect(cityClock.frame).toBe(90);
    expect(cityClock.time).toBeCloseTo(90 / 60, 9);
    const walkers = allOf(SidewalkWalker);
    for (const w of walkers.slice(0, 40)) {
      const [x, z] = expectedPlace(w);
      expect(w.transform.position.x).toBeCloseTo(x, 4);
      expect(w.transform.position.z).toBeCloseTo(z, 4);
    }
    // Every animated sign has set its glow, and the glows change over time.
    const signs = allOf(NeonSign);
    const glow = () => signs.map((s) => JSON.stringify(s.node.getComponent(MeshRenderer)!.getMaterialProperty("emission")));
    const before = glow();
    expect(before.every((g) => g !== undefined)).toBe(true);
    for (let i = 0; i < 60; i++) engine.step(1 / 60);
    const after = glow();
    expect(after.filter((g, k) => g !== before[k]).length).toBeGreaterThan(signs.length / 3);

    // Without a fixed step the clock follows the frame's delta time.
    cityClock.fixedStep = 0;
    const t = cityClock.time;
    engine.step(0.25);
    expect(cityClock.time).toBeCloseTo(t + 0.25, 9);
  }, 120_000);

  it("turns each ADR 0785 feature off for the bench's A/B (planar=, cookies=, tubes=, decals=), and turns the fans' cookies by the clock", async () => {
    expect(readBenchFlags("?bench=path")!.content).toEqual({ planar: null, cookies: null, tubes: null, decals: null });
    const flags = readBenchFlags("?bench=path&planar=off&cookies=off&tubes=on&decals=off")!;
    expect(flags.content).toEqual({ planar: "off", cookies: "off", tubes: "on", decals: "off" });
    const engine = await startScene();
    cityClock.fixedStep = 1 / 60;
    // A fan's light turns about its own axis (its forward stays down), by the clock.
    const fan = allOf(FanLight)[0]!;
    engine.step(1 / 60);
    const before = fan.transform.rotation.clone();
    for (let i = 0; i < 30; i++) engine.step(1 / 60);
    const after = fan.transform.rotation;
    expect(Math.abs(before.x * after.x + before.y * after.y + before.z * after.z + before.w * after.w)).toBeLessThan(0.999);
    // Its forward axis (the rotation matrix's third column) is where it was: the light still points down.
    const forward = (q: { x: number; y: number; z: number; w: number }) => [2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)];
    forward(after).forEach((v, i) => expect(v).toBeCloseTo(forward(before)[i]!, 5));
    expect(forward(after)[1]).toBeCloseTo(-1, 5);

    const roots = SceneManager.activeScene!.children;
    const given = applyContentFlags(roots, flags.content);
    expect(given).toEqual({ planar: "off", cookies: "off", tubes: "on", decals: "off" });
    expect(allOf(PlanarReflectionProbe)).toEqual([]);
    expect(allOf(DecalProjector)).toEqual([]);
    expect(allOf(Light).filter((l) => l.type === "area").length).toBe(24); // tubes=on: kept
    expect(allOf(Light).filter((l) => l.cookie !== "")).toEqual([]);
    // The city as built: nothing given, nothing changed.
    expect(applyContentFlags(roots, readBenchFlags("?bench=path")!.content)).toEqual({});
  }, 120_000);

  it("has the crowd's sidewalk lanes, one connected graph the crowd's simulation builds (ADR 0786 §4.10)", () => {
    const asset = json("crowd/sidewalks.crowdlanes.json") as CrowdLanesAsset;
    expect(asset.format).toBe(CROWD_LANES_FORMAT);
    const g = buildLaneGraph(asset);
    expect(g.nodeCount).toBe(8 * 8 * 4);
    expect([...g.edgeFlags].filter((f) => f & LANE_FLAGS.CROSSING).length).toBe(224);
    // Density 1 is the sample's 250 walkers.
    expect(g.totalLength * g.agentsPerMetre).toBeCloseTo(250, 0);
    // Every corner reaches every other: an agent can walk anywhere on the sidewalks.
    const seen = new Uint8Array(g.nodeCount), stack = [0];
    seen[0] = 1;
    while (stack.length) {
      const n = stack.pop()!;
      for (let k = g.nodeFirst[n]!; k < g.nodeFirst[n + 1]!; k++) {
        const e = g.nodeEdges[k]!, m = g.edgeA[e] === n ? g.edgeB[e]! : g.edgeA[e]!;
        if (!seen[m]) (seen[m] = 1), stack.push(m);
      }
    }
    expect(seen.every((v) => v === 1)).toBe(true);
  });

  it("has its walkers as an inactive Crowd too, which the crowd station swaps in at a count (ADR 0786 §4.10)", async () => {
    const set = parseCrowdSet(json("crowd/walkers.crowdset.json"), "walkers");
    expect(set.problems).toEqual([]);
    expect(set.value.archetypes.map((a) => [a.model, a.variants.length, a.clips.map((c) => c.name)])).toEqual([["asset:models/RiggedFigure.glb", 4, ["idle", "walk"]]]);
    const engine = await startScene();
    const s = findCrowdSwitch(SceneManager.activeScene!.children);
    expect(s.crowd?.node.active).toBe(false);
    expect(s.walkers?.active).toBe(true);
    expect(allOf(Crowd).length).toBe(0); // inactive: the city shows its walkers
    expect(allOf(SidewalkWalker).length).toBe(250);

    const tier = Graphics.tier.crowdDensity;
    expect(setCrowdMode(s, "crowd", 1000, tier)).toBe(true);
    expect(s.walkers!.active).toBe(false);
    expect(allOf(SidewalkWalker).length).toBe(0);
    expect(s.crowd!.density).toBeCloseTo(densityFor(1000, tier), 9);
    for (let i = 0; i < 120 && !(s.crowd!.stats && s.crowd!.stats.agents >= s.crowd!.stats.target && s.crowd!.stats.target > 0); i++) {
      engine.step(1 / 60);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // Its range takes in every lane, so the lanes ask for the count whatever the tier, and the pool holds them all.
    expect(s.crowd!.running).toBe(true);
    expect(Math.abs(s.crowd!.stats!.target - 1000)).toBeLessThanOrEqual(2);
    expect(s.crowd!.stats!.agents).toBe(s.crowd!.stats!.target);
    expect(densityFor(5000, tier) * tier * 250).toBeLessThan(s.crowd!.capacity);

    expect(setCrowdMode(s, "walkers", 0, tier)).toBe(true);
    expect(s.crowd!.node.active).toBe(false);
    expect(allOf(SidewalkWalker).length).toBe(250);
  }, 120_000);

  it("lists every art file in LICENSES.md and credits the CC BY Rigged Figure", () => {
    const licences = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
    const unlisted = files(SAMPLE).filter((f) => !UNLICENSED.some((r) => r.test(f)) && !licences.includes(`\`${f}\``));
    expect(unlisted).toEqual([]);
    const credits = readFileSync(join(SAMPLE, "CREDITS.md"), "utf8");
    expect(credits.slice(credits.indexOf("## Attribution required"), credits.indexOf("## CC0"))).toMatch(/Rigged Figure.*Cesium.*CC BY 4\.0/s);
    for (const set of ["Asphalt026C", "Concrete034"]) expect(credits).toContain(set);
  });

  it("repeats every texture a surface reads past one tile (images clamp by default, ADR 0040)", async () => {
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    const pairs = new Set<string>();
    for (const scene of ["scenes/main.scene.json", "scenes/station.scene.json"])
      for (const n of json(scene).nodes as { components?: { type: string; data: { mesh?: string; material?: string } }[] }[])
        for (const c of n.components ?? []) if (c.type === "engine.MeshRenderer" && c.data.mesh?.endsWith(".glb") && c.data.material) pairs.add(`${c.data.mesh}|${c.data.material}`);
    const tiled = [...pairs].filter((p) => glbUvsLeaveOneTile(p.split("|")[0]!.replace(/^asset:/, "")));
    expect(tiled.length).toBeGreaterThan(3); // the road, the sidewalks, the buildings
    const clamped: string[] = [];
    for (const p of tiled) {
      const material: Record<string, unknown> = json(p.split("|")[1]!.replace(/^asset:/, ""));
      for (const v of Object.values(material))
        if (typeof v === "string" && v.startsWith("asset:textures/") && Assets.importSettings(v.slice("asset:".length)).wrap !== "repeat") clamped.push(v);
    }
    expect([...new Set(clamped)].sort()).toEqual([]);
  });

  it(`stays under its ${SIZE_LIMIT_MB} MB size tripwire`, () => {
    const bytes = files(SAMPLE).reduce((sum, f) => sum + statSync(join(SAMPLE, f)).size, 0);
    expect(bytes / 2 ** 20).toBeLessThan(SIZE_LIMIT_MB);
  });
});

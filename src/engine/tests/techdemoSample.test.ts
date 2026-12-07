// The tech demo sample, "Golden Hour Harbour" (docs/design/techdemo/plan.md §5.1; ADR 0031): its project settings and
// assets parse with no problems, its scene loads headless through the public API without a warning, every asset it
// references is in the project, its compressed models decode through the model importer, every art file is in
// LICENSES.md, and the folder stays under its size tripwire.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, SceneManager, Terrain, WaterSurface } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseGraphics } from "../core/graphics";
import { settingsIssues } from "../core/settings";
import { collectAssetRefs } from "../scene/SceneLoader";
import { loadMeshes, meshTriangles } from "../scene/models";
import { parseSky } from "../sky/skyFormat";
import { decodeWaterDepthMap } from "../render/water/depthMap";
import { parseTerrain } from "../../plugins/terrain/runtime/format";
import { decodePng } from "../../plugins/terrain/runtime/png";
import "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";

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

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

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

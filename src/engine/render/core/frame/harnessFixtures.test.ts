// The reference harness's fixtures `plugin3d`, `lodfade3d` (task X7, ruling R157) and `occlusion3d` on the null device: each project's own
// folder, read as `npm run export` reads it, its project.json as the harness serves it (`tools/render-core-frame/
// project.mjs`), its plugin and scripts running, its scene drawn by a `CoreSurface` as the player's frames draw it. What
// is read back is what each fixture's report rests on: that the World makes the rows of the kind it is for, and that the
// core drew them, refused nothing; and, for the fixtures whose kind waits on a counter of the core (task X1), that a held
// scene keeps meeting the wait. No shader runs here: the pictures are the harness's to show, on a GPU.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as myco from "../../../../myco";
import { Assets, Engine, GameObject, Light, LODGroup, Material, SceneManager, Time, WorldPartition } from "../../../../myco";
import { buildPartition, partitionFiles } from "../../../../editor/partition/build";
import { addHlods, inThreadHlodPorts } from "../../../../editor/partition/hlodBuild";
import { bakeModelFile } from "../../../models";
import { resolveScene } from "../../../scene/resolvedScene";
import { readPartitionSettings } from "../../../scene/partition/settings";
import { readProject } from "../../../../node/projectFolder";
import { planPluginCode, toRuntimePlugin } from "../../../../plugins/thirdParty";
import { runtimeActivator } from "../../../../plugins/runtimeContext";
import type { AssetSource } from "../../../scene/Assets";
import type { ProjectSettingsInput } from "../../../core/settings";
import type { World } from "../../../core/World";
import { parseGraphics } from "../../../core/graphics";
import { Graphics } from "../../Graphics";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, LIGHT, LIGHT_FLAGS, LIGHTMAP, LIGHTMAP_FLAGS, MATERIAL, PASS, PASS_KIND_GEOMETRY, PASS_NAME_AMBIENT_OCCLUSION, PASS_NAME_COLOUR, PASS_NAME_CONTACT_SHADOWS, PASS_NAME_GEOMETRY, PASS_NAME_SHADOW_FIRST, STATIC_BLOCK, STATIC_BLOCK_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { FIRST_SHADER_ID } from "./shaderRegistry";
import "./parts";

const TOOLS = new URL("../../../../../tools/render-core-frame/", import.meta.url);
const folderOf = (fixture: string): string => fileURLToPath(new URL(`fixtures/${fixture}/`, TOOLS));
const SCENE = "scenes/main.scene.json";

/** A module of the harness, which is plain JavaScript. */
const harness = (path: string): Promise<Record<string, unknown>> => import(/* @vite-ignore */ new URL(path, TOOLS).href) as Promise<Record<string, unknown>>;

/** What a fixture is started with beside its folder. */
interface Start {
  /** The quality tier its frames are drawn on, of those its project.json has as the harness serves it. */
  readonly tier: string;
  /** The project's plugins left off. */
  readonly disabled?: readonly string[];
  /** Files over the folder's own (a build's). */
  readonly files?: ReadonlyMap<string, unknown>;
}

/** One fixture's World and the core's surface that draws it. */
class Fixture {
  host!: CoreHost;
  private engine: Engine | null = null;
  private surface: CoreSurface | null = null;
  private readonly offs: (() => void)[] = [];
  private draws: CoreDraw[] = [];

  get world(): World {
    return this.engine!.world;
  }

  async start(fixture: string, { tier, disabled = [], files = new Map() }: Start): Promise<this> {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = { style: {}, tabIndex: 0, width: 1280, height: 720, clientWidth: 1280, clientHeight: 720, remove() {} };
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
    const folder = await readProject(folderOf(fixture));
    // the project as run.mjs serves it: the World paused, the harness's tiers added for a run on one of them
    const { harnessProject, HARNESS_TIER_VALUES, HARNESS_SHADOW_TIER_VALUES } = await harness("project.mjs");
    const serve = harnessProject as (project: unknown, options: object) => { project: ProjectSettingsInput };
    const served = serve(folder.settings, tier.startsWith("Harness") ? { tier: HARNESS_TIER_VALUES, shadowTier: HARNESS_SHADOW_TIER_VALUES } : { tier: null });
    const assets: AssetSource = { has: (p) => files.has(p) || folder.assets.has(p), get: (p) => (files.has(p) ? files.get(p) : folder.assets.get(p)), paths: () => new Set([...folder.assets.paths!(), ...files.keys()]).values() };
    Assets.clearSources();
    Material._resetShared();
    // its scripts and its plugins' runtime halves, as every host loads them
    const plan = await planPluginCode({ json: folder.json, code: folder.scripts, disabled }, { editor: false });
    expect(plan.problems).toEqual([]);
    for (const path of folder.scripts.keys()) if (path.startsWith("scripts/")) await import(/* @vite-ignore */ `${folder.root}/${path}`);
    for (const { manifest, runtime } of plan.runtime) {
      runtimeActivator.activate(toRuntimePlugin(manifest, runtime!, (await import(/* @vite-ignore */ `${folder.root}/${runtime}`)) as Record<string, unknown>));
      this.offs.push(() => runtimeActivator.deactivate(manifest.name));
    }
    this.engine = await Engine.create({ headless: true, project: served.project, assets });
    Graphics.quality = tier;
    expect(Graphics.tier.name).toBe(tier);
    this.offs.push(registerRowWriter(() => (context): RowWriter => {
      this.host = context.host;
      return { sync() {} };
    }));
    Graphics.renderCore.frame = true; // the core's arm, as page.mjs switches it
    this.offs.push(() => void (Graphics.renderCore.frame = false));
    await SceneManager.load(SCENE);
    const dom = { clientWidth: 1280, clientHeight: 720, appendChild() {} } as unknown as HTMLElement;
    this.surface = new CoreSurface(dom, this.world.settings, "runtime", { device: "null" });
    expect(await this.surface.started).toBe(true);
    return this;
  }

  /** `n` of the engine's frames, each stepped and drawn; the draws of the last alone are kept. */
  async frames(n = 1): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.engine!.step(1 / 60);
      this.surface!.sync(this.world);
      this.surface!.render(this.world);
      await new Promise((done) => setTimeout(done, 1));
    }
    this.draws = [...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[])];
  }

  /** Frames until `ready`, and no pipeline is waited for. */
  async until(ready: () => boolean, bound = 600): Promise<void> {
    for (let i = 0; i < bound; i++) {
      await this.frames();
      if (i > 10 && ready() && this.host.diagnostics().pipelinesSettled) return;
    }
    throw new Error(`not ready in ${bound} frames`);
  }

  /** The last frame's draws of the pass named `name`, the colour pass's background fill aside. */
  drawn(name: number): CoreDraw[] {
    return this.draws.filter((d) => d.passName === name && (d.indexed || d.count !== 3));
  }

  /** How many triangles over the whole of a view the last frame's pass named `name` drew. */
  screens(name: number): number {
    return this.draws.filter((d) => d.passName === name && !d.indexed && d.count === 3).length;
  }

  /** The visible drawables, by their node's name: the material row each draws level 0 with. */
  materials(): Map<string, number> {
    const names = new Map(this.world.activeScene!.children.map((n: GameObject) => [n.entity, n.name]));
    const d = this.host.table(DRAWABLE), b = this.host.table(BATCH), out = new Map<string, number>();
    for (let row = 1; row < d.flags.length; row++) {
      if ((d.flags[row]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE)) !== (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE)) continue;
      const name = names.get(d.owner[row]!);
      if (name !== undefined) out.set(name, b.material[d.levelBatch[row * 8]! & HANDLE_INDEX_MASK]! & HANDLE_INDEX_MASK);
    }
    return out;
  }

  /** The visible drawables, by their node's name: the atlas each draws level 0 with and where in it (null: no lightmap). */
  lightmaps(): Map<string, { light: number; direction: number; flags: number; scale: number; rectangle: number[] } | null> {
    const names = new Map(this.world.activeScene!.children.map((n: GameObject) => [n.entity, n.name]));
    const d = this.host.table(DRAWABLE), b = this.host.table(BATCH), l = this.host.table(LIGHTMAP);
    const out: ReturnType<Fixture["lightmaps"]> = new Map(), drawn = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
    for (let row = 1; row < d.flags.length; row++) {
      const name = names.get(d.owner[row]!);
      if ((d.flags[row]! & drawn) !== drawn || name === undefined) continue;
      const batch = d.levelBatch[row * 8]! & HANDLE_INDEX_MASK, at = b.lightmap[batch]!;
      out.set(name, (b.flags[batch]! & BATCH_FLAGS.LIGHTMAP) === 0 ? null : { light: l.light[at]!, direction: l.direction[at]!, flags: l.flags[at]!, scale: l.scale[at]!, rectangle: [...d.params.subarray(row * 16, row * 16 + 4)] });
    }
    return out;
  }

  /** The scene's node named `name`. */
  node(name: string): GameObject {
    return this.world.activeScene!.children.find((n: GameObject) => n.name === name)!;
  }

  /** What the core refused, and what the console was told of it; empty when nothing was. */
  refused(): string[] {
    const d = this.host.diagnostics(), out: string[] = [];
    for (const count of ["errorsReported", "errorsLost", "dispatchesRefused", "hostRefusals"] as const) if (d[count] !== 0) out.push(`${count} ${d[count]}`);
    return [...out, ...vi.mocked(console.error).mock.calls.map((call) => call.join(" ")), ...this.warnings()];
  }

  /** The engine's warnings so far. */
  warnings(): string[] {
    return vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
  }

  end(): void {
    this.surface?.dispose();
    this.engine?.dispose();
    for (const off of this.offs.splice(0).reverse()) off();
    Graphics._configure(parseGraphics(undefined).graphics);
    Material._resetShared();
    Assets.clearSources();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}

let fixture: Fixture | null = null;
afterEach(() => {
  fixture?.end();
  fixture = null;
});

describe("lightmap3d and lightmapdir3d: baked scenes, drawn by the core with their lightmaps", () => {
  /** Frames until every object of `names` draws, those of `baked` with an atlas whose light is there. */
  const drawn = (f: Fixture, names: readonly string[], baked: number): Promise<void> => f.until(() => {
    const now = f.lightmaps();
    return now.size === names.length && [...now.values()].filter((l) => l !== null && l.light !== 0 && (l.direction !== 0 || l.scale === 1)).length === baked;
  });

  it("lightmap3d: each object by its own atlas and rectangle, two atlases for four of them, and the fifth by none", async () => {
    const made = await harness("fixtures/lightmap3d.mjs");
    const { objects, rectangle, ATLASES } = made as { objects(): { name: string; chart: { atlas: number } | null }[]; rectangle(chart: object): number[]; ATLASES: { scale: number; directional: boolean }[] };
    const f = (fixture = await new Fixture().start("lightmap3d", { tier: "HarnessShadows" }));
    await drawn(f, objects().map((o) => o.name), 4);
    await f.frames(4);
    const lightmaps = f.lightmaps(), atlasOf = new Map<number, number>();
    for (const { name, chart } of objects()) {
      const held = lightmaps.get(name)!;
      if (chart === null) {
        expect(held, name).toBeNull();
        continue;
      }
      const { scale, directional } = ATLASES[chart.atlas]!;
      expect([held.scale, held.rectangle, held.direction !== 0, held.flags], name).toEqual([scale, rectangle(chart), directional, LIGHTMAP_FLAGS.LIVE | (directional ? LIGHTMAP_FLAGS.DIRECTIONAL : 0)]);
      expect(atlasOf.get(chart.atlas) ?? held.light, name).toBe(held.light);
      atlasOf.set(chart.atlas, held.light);
    }
    expect(new Set(atlasOf.values()).size).toBe(2);
    // the floor, the ball, the cubes of the first atlas together and the cube without one apart, a cube being a draw a side
    const sides = (instances: number): number[] => new Array<number>(6).fill(instances);
    for (const pass of [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR]) expect(f.drawn(pass).map((d) => d.instances).sort(), `pass ${pass}`).toEqual([1, 1, ...sides(1), ...sides(2)]);
    expect(f.refused()).toEqual([]);
  }, 60_000);

  it("lightmapdir3d: one atlas with directions for four objects, its baked lamp lighting nothing and its mixed one still", async () => {
    const { CHARTS, ATLAS } = (await harness("fixtures/lightmapdir3d.mjs")) as { CHARTS: Record<string, { cell: number[] }>; ATLAS: { cells: number; scale: number } };
    const f = (fixture = await new Fixture().start("lightmapdir3d", { tier: "HarnessShadows" }));
    await drawn(f, [...Object.keys(CHARTS), "plain-ball"], 4);
    await f.frames(4);
    const lightmaps = f.lightmaps();
    expect(lightmaps.get("plain-ball")).toBeNull();
    const side = 1 / ATLAS.cells;
    for (const [name, { cell }] of Object.entries(CHARTS)) {
      expect(lightmaps.get(name), name).toMatchObject({ scale: ATLAS.scale, flags: LIGHTMAP_FLAGS.LIVE | LIGHTMAP_FLAGS.DIRECTIONAL, rectangle: [side, side, cell[0]! * side, cell[1]! * side] });
    }
    expect(new Set(Object.keys(CHARTS).map((name) => lightmaps.get(name)!.light)).size).toBe(1);
    // the lamps, told by which is baked
    const t = f.host.table(LIGHT), lamps: [boolean, boolean, boolean][] = [];
    for (let row = 1; row < t.flags.length; row++) if (t.flags[row]! & LIGHT_FLAGS.LIVE) lamps.push([(t.flags[row]! & LIGHT_FLAGS.BAKED) !== 0, (t.flags[row]! & LIGHT_FLAGS.ENABLED) !== 0, t.layerMask[row] !== 0 && t.intensity[row]! > 0]);
    expect(lamps.sort()).toEqual([[false, true, true], [true, true, false]]);
    expect(f.drawn(PASS_NAME_COLOUR).reduce((n, d) => n + d.instances, 0)).toBe(5);
    // (not lightmaps': the lamps' own light, a task of its own, and the normal map, which nothing decodes here)
    expect(f.refused().filter((line) => !/point and spot lights|ridges\.png/.test(line))).toEqual([]);
  }, 60_000);
});

describe("plugin3d: a surface a project plugin brings, drawn by the core", () => {
  it("gives each of the plugin's spheres a row of its registered shader with its own values, and draws them in the geometry pass, the colour pass and the sun's maps", async () => {
    const f = (fixture = await new Fixture().start("plugin3d", { tier: "HarnessShadows" }));
    await f.until(() => f.materials().size === 5);
    await f.frames(4);
    const rows = f.materials(), m = f.host.table(MATERIAL);
    const shader = (name: string): number => m.shader[rows.get(name)!]!;
    // the built-in surfaces draw with a built-in shader, the plugin's with its own: one shader, a block of values each
    for (const name of ["floor", "plain"]) expect(shader(name), name).toBeLessThan(FIRST_SHADER_ID);
    const foils = ["smooth", "rippled", "mirrored"];
    expect(shader("smooth")).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(new Set(foils.map(shader)).size).toBe(1);
    const blocks = foils.map((name) => Array.from(m.values.subarray(rows.get(name)! * 4, rows.get(name)! * 4 + 3)));
    expect(blocks.every(([buffer, , bytes]) => buffer !== 0 && bytes! > 0)).toBe(true);
    expect(new Set(blocks.map((b) => b.join(":"))).size).toBe(3);
    // four spheres and the floor in the views; the four spheres in the sun's maps (the floor casts nothing)
    for (const pass of [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR]) expect(f.drawn(pass).length, `pass ${pass}`).toBe(5);
    f.node("plain").transform!.position.y += 0.01; // (the sun's maps are kept while nothing moves)
    await f.frames();
    expect(f.drawn(PASS_NAME_SHADOW_FIRST).length).toBeGreaterThanOrEqual(4);
    expect(f.refused()).toEqual([]);
  }, 60_000);

  it("does not load its scene without the plugin: no run of the harness can pass by drawing something else", async () => {
    fixture = new Fixture();
    await expect(fixture.start("plugin3d", { tier: "HarnessShadows", disabled: ["fixture.foil"] })).rejects.toThrow("fixture.Foil");
  }, 60_000);
});

describe("the harness's waits on the core's counters are ones a held scene meets", () => {
  for (const name of ["skinned3d", "skinmorph3d", "terrain3d"]) {
    it(`${name}: the counter its kind waits for is above 0 in every frame once the scene is drawn, at each station the harness holds, though nothing moves`, async () => {
      const { KIND } = (await harness(`kinds/${name}.mjs`)) as { KIND: { idle: { require: readonly { key: string; op: string; value: number }[] } } };
      const [wait] = KIND.idle.require;
      expect(KIND.idle.require).toHaveLength(1);
      // the stations of its plain run (run.mjs) and of the GPU run's list (all.mjs)
      const { runsOf } = (await harness("all.mjs")) as { runsOf: (fixture: string) => { args: readonly string[] }[] };
      const { DEFAULT_STATIONS, parseStations } = (await harness("stations.mjs")) as { DEFAULT_STATIONS: readonly string[]; parseStations: (list: string) => { name: string }[] };
      const { holdStation } = (await harness("page.mjs")) as { holdStation: (engine: unknown, station: object) => unknown };
      const asked = runsOf(name).flatMap(({ args }) => (args.includes("--stations") ? [args[args.indexOf("--stations") + 1]!] : []));
      const stations = parseStations([...DEFAULT_STATIONS, ...asked].join(","));
      // the colour set's tier: with no shadow map, only what the camera sees is counted
      const f = (fixture = await new Fixture().start(name, { tier: "Harness" }));
      const read = (): number => (f.host.report().counters as Readonly<Record<string, number>>)[wait!.key.replace("counters.", "")]!;
      await f.until(() => read() > 0);
      for (const station of stations) {
        holdStation(myco, station);
        await f.frames(2);
        for (let i = 0; i < 20; i++) {
          await f.frames();
          expect(read(), `${station.name}, ${i + 1} frames on`).toBeGreaterThan(0);
        }
      }
    }, 120_000);
  }
});

const KNOB = "models/knob.obj";

/** The files the export adds to lodfade3d's folder: the partition's build and the baked model, as data addresses. */
async function lodfadeBuild(): Promise<ReadonlyMap<string, unknown>> {
  const folder = await readProject(folderOf("lodfade3d"));
  const data = (bytes: Uint8Array): string => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
  const files = new Map<string, unknown>([[KNOB, data(readFileSync(`${folder.root}/${KNOB}`))]]);
  Assets.clearSources();
  Assets.addSource({ has: (p) => files.has(p) || folder.assets.has(p), get: (p) => (files.has(p) ? files.get(p) : folder.assets.get(p)) });
  files.set(`${KNOB}.mycomesh`, data((await bakeModelFile(KNOB)).bytes));
  const settings = readPartitionSettings((Assets.get(SCENE) as { settings: { partition: unknown } }).settings.partition, [])!;
  const { build } = await addHlods(await buildPartition({ scenePath: SCENE, scene: resolveScene(SCENE), settings, scripts: [...folder.scripts.values()] }), inThreadHlodPorts());
  for (const f of partitionFiles(build)) files.set(`scenes/main.partition/${f.path}`, f.path.endsWith(".json") ? JSON.parse(new TextDecoder().decode(f.bytes)) : data(f.bytes));
  return files;
}

describe("occlusion3d: the occlusion and the contact shadows a World asks for (task D11c)", () => {
  it("draws both of them every frame of the fixture's tier, says neither is missing, and marches for no light that does not ask", async () => {
    const f = (fixture = await new Fixture().start("occlusion3d", { tier: "Occlusion" }));
    const both = (): number[] => [PASS_NAME_AMBIENT_OCCLUSION, PASS_NAME_CONTACT_SHADOWS].map((name) => f.screens(name));
    await f.until(() => both().every((drawn) => drawn === 1));
    await f.frames(3);
    expect(both()).toEqual([1, 1]);
    expect(f.refused().filter((said) => !said.includes("does not draw"))).toEqual([]);
    expect(f.warnings().filter((said) => /occlusion|contact/.test(said))).toEqual([]);
    // no light that asks: no march, and the occlusion as before
    for (const name of ["sun", "lamp"]) f.node(name).getComponent(Light)!.contactShadows = false;
    await f.frames(2);
    expect(both()).toEqual([1, 0]);
  }, 60_000);
});

describe("lodfade3d: two crossfades held part-way", () => {
  /**
   * What the geometry pass lists of what may fade, each once: a model by its node's name and the mesh level it is drawn
   * at, a static block as a cell's own content or an HLOD proxy; "whole", or its share of the fade (the pixels kept: a
   * positive share, or the ones a positive share of the same size leaves out).
   */
  function listed(f: Fixture): string[] {
    const { host } = f, d = host.table(DRAWABLE), b = host.table(BATCH), blocks = host.table(STATIC_BLOCK), passes = host.table(PASS);
    const names = new Map(["fine", "fading", "coarse"].map((name) => [f.node(name).entity, name]));
    const ranges = host.batchRanges(), streams = host.instanceStreams(), out = new Set<string>();
    for (let i = 0; i < ranges.count; i++) {
      if (passes.kind[ranges.columns.pass[i]!] !== PASS_KIND_GEOMETRY) continue;
      const batch = ranges.columns.batch[i]!, first = ranges.columns.first[i]!;
      const fades = (b.flags[batch]! & BATCH_FLAGS.FADE) !== 0;
      for (let k = first; k < first + ranges.columns.count[i]!; k++) {
        const row = streams.columns.instRow[k]!, block = d.block[row]!, name = names.get(d.owner[row]!);
        const share = fades ? String(Number(streams.columns.instFade[k]!.toFixed(4))) : "whole";
        if (block !== 0) out.add(`${blocks.flags[block]! & STATIC_BLOCK_FLAGS.PROXY ? "proxy" : "cell"} ${share}`);
        else if (name !== undefined) {
          const level = [0, 1].find((l) => [d.levelBatch[row * 8 + l]!, b.fadeBatch[d.levelBatch[row * 8 + l]!]!].includes(batch));
          out.add(`${name} level ${level} ${share}`);
        }
      }
    }
    return [...out].sort();
  }

  it("holds the model between its two meshes and a cell against its proxy: both sides listed in one frame, each pair's shares complementary", async () => {
    const f = (fixture = await new Fixture().start("lodfade3d", { tier: "Fading", files: await lodfadeBuild() }));
    // what the harness waits for (kinds/lodfade3d.mjs), on a frame it captures: an even one
    const group = f.node("fading").getComponent(LODGroup)!;
    await f.until(() => group.currentLevel === 0 && WorldPartition.stats.hlodDrawn === 2 && WorldPartition.stats.active === 2);
    await f.frames(10 + (Time.frameCount % 2));
    const held = ["cell 0.5", "cell whole", "coarse level 1 whole", "fading level 0 -0.375", "fading level 1 0.375", "fine level 0 whole", "proxy -0.5", "proxy whole"];
    expect(Time.frameCount % 2).toBe(0);
    expect(listed(f)).toEqual(held);
    // drawn by the core in both views' passes and in the sun's maps
    expect(f.drawn(PASS_NAME_GEOMETRY).length).toBeGreaterThanOrEqual(held.length);
    expect(f.drawn(PASS_NAME_COLOUR).length).toBe(f.drawn(PASS_NAME_GEOMETRY).length);
    expect(f.drawn(PASS_NAME_SHADOW_FIRST).length).toBeGreaterThan(0);
    // held: the frame between is a step away (the cell coming in), and every even one after it is the same
    await f.frames(1);
    expect(listed(f)).toEqual(expect.arrayContaining(["cell -0.5313", "proxy 0.5313"]));
    for (const n of [1, 2, 60, 240]) {
      await f.frames(n);
      expect(listed(f), `${n} frames on`).toEqual(held);
    }
    // the World paused throughout: the fades ran on real time (K68), and its own clock reads what the harness's
    // captures compare, 0
    expect([Time.timeScale, Time.time]).toEqual([0, 0]);
    expect(f.refused()).toEqual([]);
  }, 120_000);

  it("holds them where the pipelines come late, as a GPU makes them: the cells and their proxies wait for theirs, and no fade starts before all of them draw", async () => {
    const f = (fixture = await new Fixture().start("lodfade3d", { tier: "Fading", files: await lodfadeBuild() }));
    // two seconds of frames in which the core has a pipeline to make (the script waits one second for nothing to move)
    const read = f.host.diagnostics.bind(f.host);
    let making = 120;
    const late = vi.spyOn(f.host, "diagnostics").mockImplementation(() => Object.assign(read(), making > 0 ? { pipelinesSettled: false } : {}));
    for (; making > 0; making--) await f.frames();
    late.mockRestore();
    const group = f.node("fading").getComponent(LODGroup)!;
    await f.until(() => group.currentLevel === 0 && WorldPartition.stats.hlodDrawn === 2);
    await f.frames(10 + (Time.frameCount % 2));
    expect(listed(f)).toEqual(["cell 0.5", "cell whole", "coarse level 1 whole", "fading level 0 -0.375", "fading level 1 0.375", "fine level 0 whole", "proxy -0.5", "proxy whole"]);
    expect([WorldPartition.stats.active, WorldPartition.stats.loading]).toEqual([2, 0]);
  }, 120_000);

  it("fades nothing on the harness's own tiers, which is why the fixture's entry names its own", async () => {
    const f = (fixture = await new Fixture().start("lodfade3d", { tier: "HarnessShadows", files: await lodfadeBuild() }));
    const group = f.node("fading").getComponent(LODGroup)!;
    await f.until(() => WorldPartition.stats.hlodLoaded === 3 && WorldPartition.stats.active === 2 && group.currentLevel === 1);
    for (let i = 0; i < 120; i++) {
      await f.frames();
      // (a block may be listed with a share of all or nothing while it warms)
      expect(listed(f).filter((line) => !/ (whole|-?[01])$/.test(line))).toEqual([]);
    }
  }, 120_000);
});

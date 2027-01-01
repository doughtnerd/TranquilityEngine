/**
 * What the `coreReuse*.test.ts` files share (task K55): a World drawn by a `CoreSurface` over the core's null-device
 * build with the engine's parts, **built, unloaded as a scene unload does, and built again in the rows the first build
 * held**, so that what a frame draws can be compared between a World whose rows are all at generation 0 and the same
 * World in rows that were freed and handed out again. K50 (a drawable's mesh word written as a row where the core
 * reads a handle) was of this class, and no other test or fixture has a row past generation 0.
 *
 * **How a row is taken again.** The host hands out the handles it pooled (`Handles.ts`: 256 a table, filled again
 * after every `frame_begin`) before the rows the core gives back, and the core gives freed rows back first, in the
 * order they were freed. So after the unload {@link CoreReuse.unload} takes a pool's worth of handles of every table
 * and frees them at once, as a row writer would (`CoreHost.alloc` and `free` in a registered writer's `sync`), three
 * times: the pool then starts with the first build's rows, a generation or two on, and every row behind them was
 * freed once too. Nothing of the core or the host is read or set but through `CoreHost`'s own interface.
 *
 * **How it is shown.** A freed row's generation steps. {@link CoreReuse.unload} answers, for each table, the rows
 * whose generation stepped across that unload: the rows the World held. The second build's rows (the second unload's
 * answer) must each have been at generation 1 or more when it was built ({@link CoreReuse.generations} before it), and
 * hold every row the first build held (of the two tables whose rows are taken in runs, some of them): {@link builtAgain}.
 * Every build's tables are also read against the audit's table ({@link misnamed}): what each word that names a row is.
 *
 * **What is compared** ({@link CoreReuse.record}): the draws by pass (each pass's draws as the null device logged them,
 * sorted), the live drawables' bounds, visibility and level, the live rows of every table, the kinds' counters and
 * the plan's counts, and what was refused. Row numbers are left out of it: a freed row comes back in the order it was
 * freed, which need not be the order it was made in.
 */
import { expect, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { DRAWABLE, DRAWABLE_FLAGS, LOD_GROUP, LOD_GROUP_FLAGS, TABLE_MATERIAL, TABLE_SUBMESH, TABLES } from "../abi";
import type { CoreHost, PlanResult } from "../CoreHost";
import { ROW_TABLE_IDS, type CoreTable, type RowTableId } from "../CoreMemory";
import type { CoreDraw } from "../DrawLog";
import { POOL_ROWS } from "../Handles";
import { passNameLabel } from "../passNames";
import { DRAWN_COUNTER_NAMES } from "../Results";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext, type RowWriter } from "./hooks";
import { shaderRegistry } from "./shaderRegistry";
import "./parts";

type Files = Record<string, unknown>;

/** What a frame of a settled World draws and says, without a row number in it. */
export interface Drawn {
  /** By pass name: its draws over {@link CoreReuse.record}'s frames, each as a line, sorted. */
  readonly draws: Readonly<Record<string, readonly string[]>>;
  /** The live drawables: bounds, flags, layers, the views that see it, its level; sorted. */
  readonly drawables: readonly string[];
  /** The live LOD groups: sphere, the level the core chose, and why it is hidden (0: it is not; 2: occluded); sorted. */
  readonly groups: readonly string[];
  /** Live rows by table id. */
  readonly rows: Readonly<Record<number, number>>;
  /** The kinds' counters of the last frame, and the plan's counts. */
  readonly counters: Readonly<Record<string, number>>;
  /** Everything refused or warned of; empty when nothing was. */
  readonly refused: readonly string[];
}

/** By table id: rows. */
export type Rows = ReadonlyMap<number, readonly number[]>;

const defaults = parseGraphics(undefined).graphics;

/** Every row table by its id. */
const ROW_TABLES = new Map<number, CoreTable>(TABLES.filter((table) => (ROW_TABLE_IDS as readonly number[]).includes(table.id)).map((table) => [table.id, table]));

/** One draw as a line: its pipeline's key, what it draws of its buffers, and its instances. */
const line = (d: CoreDraw): string => `${d.pipelineKey.toString(16)} ${d.indexed ? (d.indexU32 ? "u32" : "u16") : "plain"} ${d.count}@${d.first}+${d.baseVertex} x${d.instances}@${d.firstInstance}`;

const round = (v: number): number => Math.round(v * 1e4) / 1e4;

/** One started surface, whose World is built, unloaded and built again. */
export class CoreReuse {
  world!: World;
  /** The engine: a plugin's service that works in the World's steps (the Terrain plugin's reading its asset) is stepped through it. */
  engine!: Engine;
  host!: CoreHost;
  /** What the surface hands each of its parts (a built-in drawer's core half is made from it). */
  context!: CoreFrameContext;
  /** The last plan's summary. */
  summary: PlanResult | null = null;
  private surface: CoreSurface | null = null;
  private readonly offs: (() => void)[] = [];
  private readonly tier = Graphics.quality;
  private seen: CoreDraw[] = [];
  /** How many times the next `sync` takes and frees a pool of each of `tables`. */
  private pools = 0;
  private tables: readonly RowTableId[] = [];
  private leftOut = 0;

  /** A started surface on tier `tier` (a tier of the engine's, or `Plain`: `coreReach.testSupport.ts`) over a project of `files`, its World empty. */
  async start(tier: string, files: Files): Promise<this> {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no platform decoder in Node")));
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.scene.json": { format: "myco.scene@1", nodes: [] }, ...files }));
    Material._resetShared();
    this.engine = await Engine.create({ headless: true });
    const high = defaults.tiers.find((t) => t.name === "High")!;
    // `Direct`: High with no occlusion buffer, so no view is culled on the GPU (`viewRows.ts`) and a batch's draw is
    // logged with its indices and instances, where a culled view's is an indirect draw whose counts the log cannot say.
    const more = [{ ...high, name: "Plain", shadowCascades: 1, virtualShadows: false }, { ...high, name: "Direct", occlusionBuffer: "off" as const, virtualShadows: false }];
    // (the engine's own tiers with their lights' own shadow maps, whose draws are compared)
    Graphics._configure({ ...defaults, tiers: [...defaults.tiers.map((t) => ({ ...t, virtualShadows: false })), ...more] });
    expect(Graphics._apply(tier)).toBe(true);
    await SceneManager.load("s.scene.json");
    this.offs.push(
      registerRowWriter(() => (context): RowWriter => {
        this.context = context;
        this.host = context.host;
        return {
          // A row writer that makes rows and gives them back at once (see the file's header).
          sync: () => {
            if (this.pools === 0) return;
            this.pools--; // a pool a frame: each frame's `frame_begin` fills the pools again
            for (const table of this.tables) {
              for (let i = 0; i < POOL_ROWS; i++) {
                const handle = context.host.alloc(table);
                if (handle === 0) break;
                context.host.free(table, handle);
              }
            }
          },
          apply: (summary) => void (this.summary = summary),
        };
      }),
    );
    this.world = World.require();
    const dom = { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
    this.surface = new CoreSurface(dom, this.world.settings, "runtime", { device: "null" });
    expect(await this.surface.started).toBe(true);
    await this.frames(1);
    return this;
  }

  /** A camera at the World's middle height, five metres back, looking along +Z. */
  camera(): Camera {
    const camera = GameObject.create("camera");
    camera.transform!.position.set(0, 0.5, -5);
    return camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never) as Camera;
  }

  /** The three lights that cast (`coreReach.testSupport.ts`): the sun, a spot light above, a point light in front. */
  lights(): void {
    const light = (name: string, position: readonly [number, number, number], angles: readonly [number, number, number], props: Files): void => {
      const node = GameObject.create(name);
      node.transform!.position.set(...position);
      node.transform!.eulerAngles = [...angles];
      node.addBehavior(Light, { castShadows: true, ...props } as never);
    };
    light("sun", [0, 0, 0], [0.9, -0.5, 0], { type: "directional", sun: true });
    light("spot", [0, 4, 0], [Math.PI / 2, 0, 0], { type: "spot", spotAngle: 90, range: 8 });
    light("point", [0, 1.5, -2], [0, 0, 0], { type: "point", range: 8 });
  }

  /** `n` frames; their draws are kept with those before. */
  async frames(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.world.advanceClock(1 / 60);
      this.surface!.sync(this.world);
      this.surface!.render(this.world);
      await new Promise((done) => setTimeout(done, 1));
      this.seen.push(...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[]));
    }
  }

  /** Frames until nothing is left to make: the files read, the pipelines made, and drawn with them. */
  async settle(): Promise<void> {
    for (let i = 0, quiet = 0; i < 200 && (i < 24 || quiet < 8); i++) {
      await this.frames(1);
      quiet = this.host.diagnostics().pipelinesSettled ? quiet + 1 : 0;
    }
    expect(this.host.diagnostics().pipelinesSettled).toBe(true);
    const registry = shaderRegistry(this.host), before = registry.refusals();
    await this.frames(2);
    this.leftOut = registry.refusals() - before;
  }

  /** Forgets the draws so far. */
  forget(): void {
    this.seen = [];
  }

  /** The draws kept so far, by pass, sorted. */
  draws(): Record<string, string[]> {
    const draws: Record<string, string[]> = {};
    for (const d of this.seen) (draws[passNameLabel(d.passName)] ??= []).push(line(d));
    for (const pass of Object.keys(draws)) draws[pass]!.sort();
    return draws;
  }

  /** Whether a frame since the last {@link forget} drew in each of `passes` (by name: `geometry`, `colour`, `shadow0`…). */
  drew(...passes: readonly string[]): boolean {
    return passes.every((pass) => this.seen.some((d) => passNameLabel(d.passName) === pass));
  }

  /**
   * The World as drawn once it is steady. Waits for `ready` (the kind's own sign that it is drawn: what it loads may
   * arrive after the pipelines of what is there already are made), settles, has every light's shadow map drawn again
   * (each light moves a little; a map is kept while nothing changes) and settles again; then samples (the draws of
   * three frames after each light moved, and of three after it moved back) until two samples running are the same,
   * and answers the last.
   */
  async record(ready: () => boolean = () => true): Promise<Drawn> {
    for (let i = 0; i < 600 && !ready(); i++) await this.frames(1);
    expect(ready(), "the World's own sign that it is drawn").toBe(true);
    await this.settle();
    this.nudge(1);
    await this.settle();
    this.nudge(-1);
    let last = await this.sample();
    for (let i = 0; i < 20; i++) {
      const next = await this.sample();
      if (JSON.stringify(next) === JSON.stringify(last)) return next;
      last = next;
    }
    expect.fail("the World's draws did not come to rest: two samples running were never the same");
  }

  /** The draws of three frames after each light moved and three after it moved back, and the rows at the end. */
  private async sample(): Promise<Drawn> {
    this.forget();
    this.nudge(1);
    await this.frames(3);
    this.nudge(-1);
    await this.frames(3);
    return this.drawn();
  }

  /** What the frames since the last {@link forget} drew, and the World's rows now. */
  drawn(): Drawn {
    const host = this.host, now = host.diagnostics();
    const d = host.table(DRAWABLE), drawables: string[] = [];
    for (let row = 1; row < d.flags.length; row++) {
      if (!(d.flags[row]! & DRAWABLE_FLAGS.LIVE)) continue;
      const bounds = Array.from(d.worldBounds.subarray(row * 8, row * 8 + 8), round).join(",");
      drawables.push(`bounds ${bounds} flags ${d.flags[row]} layers ${d.layerMask[row]} seen ${d.visMask[row]} level ${d.level[row]} role ${d.occlusionRole[row]}`);
    }
    drawables.sort();
    const g = host.table(LOD_GROUP), groups: string[] = [];
    for (let row = 1; row < g.flags.length; row++) {
      if (!(g.flags[row]! & LOD_GROUP_FLAGS.LIVE)) continue;
      groups.push(`sphere ${Array.from(g.sphere.subarray(row * 4, row * 4 + 4), round).join(",")} level ${g.level[row]} hidden ${g.hidden[row]}`);
    }
    groups.sort();
    const rows: Record<number, number> = {};
    for (const id of ROW_TABLE_IDS) rows[id] = id < 16 ? now.rowsLive[id]! : now.rowsLiveHigh[id - 16]!;
    const counters: Record<string, number> = {};
    for (const name of DRAWN_COUNTER_NAMES) counters[name] = now[name];
    for (const name of ["clusterPagesDrawn", "clusterPagesRequested", "crowdInstances", "pipelineFallbackDraws", "pipelineSkippedDraws"] as const) counters[name] = now[name];
    const s = this.summary!;
    for (const name of ["viewCount", "passCount", "rangeCount", "instanceCount", "drawCalls", "triangles"] as const) counters[name] = s[name] as number;
    return { draws: this.draws(), drawables, groups, rows, counters, refused: this.refused() };
  }

  /** Every light moves a little (`way` 1) or back (-1), so the next frame draws its shadow map again. */
  private nudge(way: 1 | -1): void {
    for (const light of GameObject.findObjectsOfType(Light)) {
      const transform = light.node.transform!, { x, y, z } = transform.position;
      if (light.type === "directional") transform.rotateX(0.01 * way);
      else transform.position.set(x + 0.01 * way, y, z);
    }
  }

  /** Everything the core says was refused, by where it says it; empty when nothing was (`coreReach.testSupport.ts`). */
  refused(): string[] {
    const d = this.host.diagnostics(), out: string[] = [];
    for (const count of ["errorsReported", "errorsLost", "dispatchesRefused", "hostRefusals", "staleWrites", "createRefused"] as const) if (d[count] !== 0) out.push(`${count} ${d[count]}`);
    if (this.leftOut !== 0) out.push(`material rows still left out: ${this.leftOut}`);
    for (const call of vi.mocked(console.error).mock.calls) out.push(String(call[0]));
    for (const call of vi.mocked(console.warn).mock.calls) if (/render core reported|threw or trapped|refused|not registered|cannot|can't|could not|is full/.test(String(call[0]))) out.push(String(call[0]));
    return out;
  }

  /** Each row table's generations now, by table id. A copy: a table's view is not held across a frame. */
  generations(): Map<number, Uint16Array> {
    const out = new Map<number, Uint16Array>();
    for (const [id, table] of ROW_TABLES) {
      const gen = (this.host.table(table) as unknown as { gen?: Uint16Array }).gen;
      if (gen && gen.length > 0) out.set(id, gen.slice());
    }
    return out;
  }

  /**
   * Unloads the World as a scene unload does (every scene node destroyed, each component released to the surface as
   * `world.render` would be told), after `drop` has taken back what the World holds outside its nodes; waits until no
   * table has a live row; then has the freed rows handed out first (the file's header) and loads an empty scene.
   * Answers the rows the World held: those whose generation stepped across the unload.
   */
  async unload(drop: () => void = () => {}): Promise<Rows> {
    const before = this.generations();
    const live = this.liveTables();
    const world = this.world, surface = this.surface!;
    drop();
    world.render = surface as never;
    for (const scene of [...world.sceneNodes]) SceneManager.unload(scene);
    world.applyDestroys(); // (the frame's end, which these frames do not run)
    world.render = null;
    await this.frames(1);
    for (let i = 0; i < 100 && this.liveTables().length > 0; i++) await this.frames(1);
    expect(this.liveTables(), "tables that still hold a live row after the unload").toEqual([]);
    await this.frames(2); // the plan that frees the last rows, and the frame that takes them back
    const held = new Map<number, number[]>();
    for (const [id, gen] of this.generations()) {
      const was = before.get(id), rows: number[] = [];
      for (let row = 1; row < gen.length; row++) if (gen[row]! > (was?.[row] ?? 0)) rows.push(row);
      if (rows.length > 0) held.set(id, rows);
    }
    // The pools: three times a pool of every table the World had rows in, each in a frame of its own.
    this.tables = ROW_TABLE_IDS.filter((id) => live.includes(id) || held.has(id));
    this.pools = 3;
    for (let i = 0; i < 100 && this.pools > 0; i++) await this.frames(1);
    expect(this.pools).toBe(0);
    await this.frames(3);
    await SceneManager.load("s.scene.json");
    return held;
  }

  /** What the core holds for the host now: the meshes given to it and not freed, its live textures, and the host's buffers live. */
  holds(): { meshes: number; textures: number; buffers: number } {
    const now = this.host.diagnostics();
    return { meshes: now.meshesHeld, textures: now.texturesLive, buffers: now.buffersLive };
  }

  /** The tables with a live row, by id. */
  liveTables(): number[] {
    const now = this.host.diagnostics();
    return ROW_TABLE_IDS.filter((id) => (id < 16 ? now.rowsLive[id]! : now.rowsLiveHigh[id - 16]!) > 0);
  }

  /** Disposes the surface and puts everything {@link start} set back. */
  end(): void {
    this.surface?.dispose();
    for (const off of this.offs.splice(0)) off();
    Graphics._configure(defaults);
    Graphics._apply(this.tier);
    Material._resetShared();
    Assets.clearSources();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}

/** What three builds of one World drew ({@link builtAgain}). */
export interface Builds {
  /** The World in rows at generation 0. */
  readonly first: Drawn;
  /** The World made as the first time, in the rows the first build held. */
  readonly second: Drawn;
  /** The World made in another order, in rows the builds before held: a row holds what another row held. */
  readonly between: Drawn;
  /** The rows the first build held, by table. */
  readonly held: Rows;
}

/** `makers` called in turn, starting at the `order`-th: a World's things made in another order hold other rows. */
export async function inOrder(order: number, makers: readonly (() => void | Promise<void>)[]): Promise<void> {
  for (let i = 0; i < makers.length; i++) await makers[(i + order) % makers.length]!();
}

/**
 * **The audit's table** (task K55): every column of a table whose word names a row of another, and what the host
 * writes there: the `row` alone, or the whole `handle` (the row with its generation above bit 22). The core takes
 * every one of them through `index_of`, which reads either; some readers also need the handle's generation, and
 * take a word with another for none: a drawable's `mesh` (`cull/mod.rs`' `local_of` and `frame.rs`' casters' box),
 * a batch's `mesh` (the draws hand it whole to the geometry store, which holds each mesh's buffers by its handle:
 * `passes/kinds/mesh.rs`, `passes/cascades.rs`), a skin instance's `mesh` (`passes/kinds/skin.rs`' `skin_source`)
 * and a terrain's `material` (`terrain/plan.rs`' `material_row`), all written as handles. A column
 * that turns from one to the other is to be read against its readers again (K50 was a row where a handle was read).
 * [table, column, the table it names, what is written]. (`CrowdArchetype.meshes` names no row: `crowds/plan.rs`.)
 */
const NAMES: readonly (readonly [number, string, number, "row" | "handle"])[] = [
  [1, "levelBatch", 2, "row"], [1, "casterBatch", 2, "row"], [1, "mesh", 3, "handle"], [1, "matFirst", 5, "row"], [1, "lodGroup", 19, "row"], [1, "skinMeshInstance", 21, "row"], [1, "block", 23, "row"],
  [2, "mesh", 3, "handle"], [2, "material", 5, "row"], [2, "submeshFirst", 4, "row"], [2, "fadeBatch", 2, "row"], [2, "lightmap", 31, "row"],
  [3, "submeshFirst", 4, "row"], [3, "clusterModel", 24, "row"],
  [21, "mesh", 3, "handle"],
  [25, "model", 24, "handle"],
  [26, "material", 5, "handle"], [26, "impostorMaterial", 5, "handle"],
  [28, "material", 5, "handle"], [29, "terrain", 28, "handle"],
  [30, "terrain", 28, "handle"], [30, "mesh", 3, "handle"], [30, "material", 5, "handle"],
];

/**
 * The words of live rows that name a row otherwise than {@link NAMES} says: a handle whose generation is not the
 * row's now (a handle kept from before the row was freed), a bare row where a handle is written, a handle where a
 * bare row is. A row at generation 0 tells the two apart for no word, so a first build's words all pass.
 */
export function misnamed(host: CoreHost): string[] {
  const out: string[] = [];
  const table = (id: number): Record<string, ArrayLike<number> | undefined> => host.table(TABLES.find((t) => t.id === id)!) as unknown as Record<string, ArrayLike<number> | undefined>;
  for (const [from, name, to, written] of NAMES) {
    const source = table(from), words = source[name]!, flags = source.flags, generations = table(to).gen!;
    // (table 29, the frame's patch list, has no flags: every word of it that is not 0 is read)
    const rows = flags ? flags.length : words.length, lanes = Math.max(1, Math.round(words.length / rows));
    for (let row = 1; row < rows; row++) {
      if (flags && !(flags[row]! & 1)) continue;
      for (let lane = 0; lane < lanes; lane++) {
        const word = words[row * lanes + lane]!, at = word & 0x3fffff, generation = word >>> 22, now = generations[at] ?? -1;
        if (word === 0 || (generation === 0 && now === 0)) continue;
        const is = generation === 0 ? "row" : generation === now ? "handle" : `handle of generation ${generation} to a row at ${now}`;
        if (is !== written) out.push(`table ${from} row ${row} ${name}[${lane}] -> table ${to} row ${at}: a ${is}, where a ${written} is written`);
      }
    }
  }
  return out;
}

/**
 * A record without what depends on which row a thing stands in: a draw's place among its pass's instances and in its
 * buffers (the streams and the shared buffers are filled in row order). What is left of a draw is its pipeline, its
 * count and its instances.
 */
export function loosely(drawn: Drawn): Drawn {
  const draws: Record<string, string[]> = {};
  for (const [pass, lines] of Object.entries(drawn.draws)) draws[pass] = lines.map((l) => l.replace(/@\d+\+-?\d+ /, " ").replace(/@\d+$/, "")).sort();
  return { ...drawn, draws };
}

/**
 * The whole of a reuse case. `build(order)` makes the World (after a camera and the lights); `ready` is its sign that
 * it is drawn (by default: a frame since the build drew in each of the view's passes and of the lights' first maps); `extra`
 * runs after each build's record (a fade, a state to keep). The World is built and recorded three times, unloaded (`drop` first)
 * after each: as it is (`order` 0), as it is again, and with its things made in another order (`order` 1). Expects
 * that after each unload the core holds no mesh and no texture (a free the host leaves out shows there: K63),
 * that the second and third builds stood in rows at generation 1 or more, the second in every row the first held,
 * and that all three held rows of the same tables; answers the three records for the case to compare (and to say
 * what its kind must have drawn).
 */
export async function builtAgain(
  r: CoreReuse,
  build: (order: number) => void | Promise<void>,
  drop: () => void = () => {},
  extra: () => Promise<void> = async () => {},
  ready: () => boolean = () => r.drew("geometry", "colour", "shadow0", "shadow1", "shadow2"),
): Promise<Builds> {
  const once = async (order: number): Promise<Drawn> => {
    r.forget();
    r.camera();
    r.lights();
    await build(order);
    const drawn = await r.record(ready);
    await extra();
    expect(misnamed(r.host), "words that name a row otherwise than the audit's table says").toEqual([]);
    return drawn;
  };
  const first = await once(0);
  const live = r.holds().buffers;
  const held = await r.unload(drop);
  // No mesh and no texture. Of the host's buffers a writer may keep some for the next World (the materials' blocks are
  // carved out of buffers their writer frees with the surface, `materialBlocks.ts`): no more than the World held
  // drawn, and the same after every unload, or each build leaves one behind.
  const nothing = { meshes: 0, textures: 0, buffers: r.holds().buffers };
  expect(nothing.buffers, "the host's buffers left once the first build was freed, against those it held drawn").toBeLessThanOrEqual(live);
  expect(r.holds(), "what the core holds once the first build was freed").toEqual(nothing);
  const drawn: Drawn[] = [];
  for (const order of [0, 1]) {
    const before = r.generations();
    drawn.push(await once(order));
    const again = await r.unload(drop);
    expect(r.holds(), `what the core holds once a later build (order ${order}) was freed`).toEqual(nothing);
    for (const [table, rows] of held) {
      const taken = again.get(table) ?? [];
      expect(taken.filter((row) => (before.get(table)?.[row] ?? 0) === 0), `table ${table}: rows of a later build (order ${order}) that were never freed before`).toEqual([]);
      // Built as it was, the World takes every row it held; but a run of rows side by side (a mesh's submeshes, a
      // multi-material's rows: `CoreHost.allocRun`) is found wherever the freed rows, in the order they were freed,
      // have one, so of those two tables some row it held must be taken. Made in another order, any freed row may be.
      // (A row the first build made and freed while it was built, `fadeTwins.ts`', is taken before those it held: one
      // held row may be left for each.)
      const left = rows.filter((row) => !taken.includes(row));
      const passing = [...(before.get(table) ?? [])].filter((generation, row) => generation !== 0 && !rows.includes(row)).length;
      if (order !== 0) continue;
      if (table === TABLE_SUBMESH || table === TABLE_MATERIAL) expect(left.length, `table ${table}: rows of the first build the second did not take`).toBeLessThan(rows.length);
      else if (left.length > passing) expect(left, `table ${table}: rows of the first build the second did not take`).toEqual([]);
    }
    expect([...again.keys()].sort(), `the tables a later build (order ${order}) held rows of`).toEqual([...held.keys()].sort());
  }
  return { first, second: drawn[0]!, between: drawn[1]!, held };
}

/**
 * Expects of {@link builtAgain}'s three records that the second is the first, and the third the first but for a draw's
 * places. `places` false: the second too but for a draw's places, for a World whose rows come back in another order
 * than they were made in (its batches then stand in other rows than the first time, and a pass's instances are in
 * batch row order).
 */
export function expectSame({ first, second, between }: Builds, places = true): void {
  expect(first.refused).toEqual([]);
  if (places) expect(second).toEqual(first);
  else expect(loosely(second)).toEqual(loosely(first));
  expect(loosely(between)).toEqual(loosely(first));
}

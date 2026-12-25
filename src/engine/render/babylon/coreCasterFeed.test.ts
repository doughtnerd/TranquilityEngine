// ADR 0827, ADR 0829 (the proof's task P4c): with `Graphics.renderCore.casterFeed` on, the virtual shadow maps' caster
// table takes the thin batches' casters from the render core's caster rows, and what the table holds and dirties is
// what it holds and dirties with the switch off.
//
// A `BabylonMeshes` feature on Babylon's NullEngine (with stand-in GPU buffers, as a WebGPU engine's are), driven as
// the renderer drives it (`coreBatchFeed.test.ts`), with `Graphics.renderCore.extraction` on in both runs: the frame's
// caster list then has the sources the core's lists fill. The caster table is the product's own (`VsmCasterFeed` into
// a `VsmCasterTable`), offered the core's feed as `virtualShadowTask.ts` offers it (`offerCasterFeed`), and read where
// the GPU reads it: the rows and the dirty boxes `VsmCasterTable.upload` writes each frame. The same seeded scene is
// played twice, switch off and switch on, and each frame's rows are compared as a set, value for value, with the
// differences the design names allowed by name:
//
// - a box from the core is the drawable's box rounded outwards (ruling R47): it contains the table's own, and is
//   within a millionth of it;
// - a caster the core keeps a mover where the table's own walk forgot its motion (it matches a source's instances by
//   their matrices when the source's count changes, so one that moved in that frame, or that casts with another
//   level's batch, is a first sight there). The other way round is a failure.
//
// Dirty boxes are compared on the frames whose rows, and the frame before's, are the same in both runs.
//
// Not covered, for NullEngine has neither: the pages the boxes invalidate and the picture, which are the GPU's to show.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { WebGPUDataBuffer } from "@babylonjs/core/Meshes/WebGPU/webgpuDataBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import type { GpuCommands } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { VsmCasterTable } from "../vsm/casters";
import type { VsmBinDraw } from "../vsm/index";
import { CASTER, CASTER_FLAGS, DIRTY } from "../vsm/layout";
import type { VsmRasterBin } from "../vsm/raster";
import type { CoreCasterFeed } from "./coreCasterFeed";
import { coreFeedsOf, coreFrameTaken, offerCasterFeed, offerCoreFeed } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import { VsmCasterFeed } from "./virtualShadowCasters";
import { meshesInto, viewFor } from "./featureIds.testSupport";

/** A NullEngine whose vertex and index buffers carry a stand-in GPU buffer each (a WebGPU engine's have a GPUBuffer). */
class BufferedNullEngine extends NullEngine {
  private made = 0;
  override createVertexBuffer(): WebGPUDataBuffer {
    return this.buffer("vertices");
  }
  override createDynamicVertexBuffer(): WebGPUDataBuffer {
    return this.buffer("vertices");
  }
  override createIndexBuffer(): WebGPUDataBuffer {
    return this.buffer("indices");
  }
  private buffer(kind: string): WebGPUDataBuffer {
    const b = new WebGPUDataBuffer({ label: `${kind} ${this.made++}` });
    b.references = 1;
    return b;
  }
}

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs): a model the import pipeline gives levels. */
function bumpyObj(name: string, rows = 16, columns = 24): string {
  const lines = [`o ${name}`];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k * 0.5).toFixed(5)} ${(y * k * 0.5).toFixed(5)} ${(z * k * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

const ROCK = "asset:models/rock.obj";
const TREE = "asset:models/tree.obj";
const CUBE = "builtin:cube";
const GREEN = "asset:materials/green.material.json";
const RED = "asset:materials/red.material.json";
const BLUE = "asset:materials/blue.material.json";
const SOLO = "asset:materials/solo.material.json";
const LEAF = "asset:materials/leaf.material.json";
// A 1×1 PNG: the runtime only needs the files to be there (NullEngine textures load nothing).
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const IMPOSTOR = { layout: "hemisphere", frames: 16, resolution: 2048 };

/** A caster's row as the GPU would hold it, without what only names it in one run (its ids). */
interface Row {
  /** Everything but its box, whether it is a mover and its bin's pool. */
  key: string;
  mover: boolean;
  box: number[];
}
/** One frame of the caster table. */
interface Shot {
  rows: Row[];
  /** The dirty boxes written: `kind` (still 0, mover 1), then the box. */
  boxes: number[][];
  /** Rows written to the GPU, and sources whose casters were the core's rows. */
  uploads: number;
  walks: number;
  /**
   * The casters pass's sources in the caster list (the core's lists fill them, but in a frame the feature lists itself;
   * the seeded scenes have no static block, whose instances the feature would list beside the core's), and the list's
   * other meshes.
   */
  coreSources: number;
  others: number;
}

const viewAt = (key: string, x: number, z: number): VisibilityView =>
  makeView({ key, kind: "camera", position: [x, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

/** A group of size 1 at (x, 0, z) whose levels stop at the screen heights `levels`, and its renderers, one a mesh. */
const group = (name: string, x: number, z: number, levels: readonly number[], meshes: readonly { mesh: string; material?: string; castShadows?: boolean }[]): MeshRenderer[] => {
  const parent = GameObject.create(name);
  parent.transform!.position.set(x, 0, z);
  const g = parent.addComponent(LODGroup);
  g.levels = [...levels];
  g.size = 1;
  return meshes.map((m, i) => {
    const child = GameObject.create(`${name}-${i}`, { parent });
    child.transform!.position.set(i * 0.25, 0, 0);
    return child.addBehavior(MeshRenderer, m);
  });
};

const ROWS = { label: "rows" } as unknown as GpuBuffer;
const DIRTY_BOXES = { label: "dirty" } as unknown as GpuBuffer;
const label = (b: unknown): string => (b as { label: string }).label;

/** One feature, its scene, its World, the core's host, and the virtual shadow maps' caster table over them. */
class Rig {
  engine!: Engine;
  nullEngine!: NullEngine;
  scene!: BabylonScene;
  lib!: BabylonMaterialLibrary;
  feature!: BabylonMeshes;
  host: CoreHost | null = null;
  service!: VisibilityService;
  /** The caster table, the bins it was given, and the core's caster feed once a host had it loaded. */
  readonly table = new VsmCasterTable(65536, 4096);
  readonly bins = new Map<number, VsmBinDraw>();
  readonly raster = new Map<number, VsmRasterBin>();
  vsm!: VsmCasterFeed;
  core: CoreCasterFeed | null = null;
  private takeCore: (() => void) | null = null;
  /** Casters the renderer lists beside the mesh feature's (lines, trails: `dynamicMeshes.casters`). */
  readonly extras: AbstractMesh[] = [];
  private readonly casters: AbstractMesh[] = [];
  /** The feature's caster ids into `casters`, as the feature set takes them: one sink, so a frame makes none. */
  private readonly casterIds = meshesInto(this.casters);
  /** The rows the GPU would hold by caster id, and what was written since the last `read`. */
  private readonly rows = new Map<number, Uint32Array>();
  private boxes: number[][] = [];
  uploads = 0;
  walks = 0;
  refused = 0;
  /** What the test's own feed does to a frame before `frame_begin`: null, nothing. */
  meddle: ((capacities: FrameCapacities, settings: FrameInputs) => void) | null = null;
  private readonly commands = {
    record: () => {},
    submitted: () => {},
    write: (buffer: GpuBuffer, offset: number, bytes: ArrayBufferView) => {
      const words = bytes as Uint32Array;
      if (buffer === ROWS) {
        this.uploads++;
        const id = offset / (CASTER.WORDS * 4);
        if ((words[CASTER.FLAGS]! & CASTER_FLAGS.LIVE) === 0) this.rows.delete(id);
        else this.rows.set(id, words.slice());
      } else if (buffer === DIRTY_BOXES) {
        const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
        for (let b = 0; b < words.length; b += DIRTY.WORDS) this.boxes.push([words[b + DIRTY.KIND]!, floats[b + DIRTY.BOX_MIN]!, floats[b + DIRTY.BOX_MIN + 1]!, floats[b + DIRTY.BOX_MIN + 2]!, floats[b + DIRTY.BOX_MAX]!, floats[b + DIRTY.BOX_MAX + 1]!, floats[b + DIRTY.BOX_MAX + 2]!]);
      }
    },
  } as unknown as GpuCommands;

  static async make(): Promise<Rig> {
    const rig = new Rig();
    rig.engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/yard.scene.json");
    await loadMeshes(ROCK);
    await loadMeshes(TREE);
    await loadMeshes(CUBE);
    rig.nullEngine = new BufferedNullEngine();
    rig.scene = new BabylonScene(rig.nullEngine);
    rig.lib = new BabylonMaterialLibrary(rig.scene, { editorPicking: () => false });
    rig.feature = new BabylonMeshes({ scene: rig.scene, materials: rig.lib, probes: { any: false, version: 0, lookup: () => null } });
    const table = rig.table, bins = rig.bins, raster = rig.raster;
    let nextBin = 0;
    rig.vsm = new VsmCasterFeed(
      { addCaster: () => table.add(), setCaster: (id, state) => table.set(id, state), removeCaster: (id) => table.remove(id), addBin: (draw) => (bins.set(nextBin, draw), nextBin++), removeBin: (id) => void bins.delete(id) },
      { setBin: (bin, draw) => void (draw ? raster.set(bin, draw) : raster.delete(bin)) },
      { createSampler: () => ({ label: "sampler" }) },
    );
    // As `virtualShadowTask.ts`'s `SceneShadows` offers it, which needs a WebGPU device to be made.
    rig.takeCore = offerCasterFeed(rig.scene, (feed) => {
      rig.core = feed;
      if (feed) {
        const walk = feed.walk.bind(feed);
        vi.spyOn(feed, "walk").mockImplementation((...args) => (rig.walks++, walk(...args)));
      }
    });
    rig.service = (await _startWorldService(rig.engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    return rig;
  }

  dispose(): void {
    this.vsm.dispose();
    this.takeCore?.();
    this.host?.dispose();
    Material._resetShared();
    this.feature.dispose();
    this.lib.dispose();
    this.scene.dispose();
    this.nullEngine.dispose();
    this.engine.dispose();
  }

  /** One frame as the renderer runs it, and the host made after the first (`BabylonRenderer.loadCore`). */
  async step(views: readonly FeatureView[], shots: readonly VisibilityView[]): Promise<void> {
    this.frame(views, shots);
    if (this.host !== null) return;
    // A feed of the test's own, after the features': it can cut a frame's lists short or have the core refuse it.
    const feed: CoreFeed = { part: null, prepare: (_host, capacities, settings) => this.meddle?.(capacities, settings), write() {}, apply() {}, detach() {} };
    offerCoreFeed(this.scene, feed);
    this.host = await CoreHost.create(coreFeedsOf(this.scene));
  }

  /** One frame as the renderer runs it: the mesh feature, the core's frame, then the caster table (`SceneShadows.beginFrame`). */
  frame(views: readonly FeatureView[], shots: readonly VisibilityView[]): void {
    const { engine, feature, service, host } = this;
    engine.step(1 / 60);
    feature.sync(engine.world);
    for (let k = 0; k < shots.length; k++) (views[k] as { result: FeatureView["result"] }).result = service.select(shots[k]!);
    feature.prepareViews(views, views[0]!.result);
    const time = engine.world.time;
    if (!coreFrameTaken(this.scene) && host !== null && host.frame({ frame: time.frameCount, dt: time.deltaTime, time: time.time, origin: [0, 0, 0] }).refused) this.refused++;
    const casters = this.casters;
    casters.length = 0;
    feature.casters(this.casterIds);
    for (let i = 0; i < this.extras.length; i++) casters.push(this.extras[i]!);
    this.scene.incrementRenderId(); // each update is a frame: Babylon keeps a world matrix computed in the same render
    this.vsm.update(casters, undefined, Infinity, null, this.core);
    this.table.upload(this.commands, ROWS, DIRTY_BOXES);
  }

  /** The frame just run. */
  read(): Shot {
    const rows: Row[] = [];
    const materials = new Map(this.scene.materials.map((m) => [m.uniqueId, m.name]));
    for (const words of this.rows.values()) {
      const f = new Float32Array(words.buffer, words.byteOffset, words.length);
      const flags = words[CASTER.FLAGS]!, bin = words[CASTER.BIN]! | 0;
      const draw = this.bins.get(bin), drawn = this.raster.get(bin);
      // a bin by what it draws: the index range, the kind, and the vertices (a model's sources share them)
      const binned = draw && drawn ? `${draw.firstIndex}+${draw.indexCount} ${drawn.kind} ${label(drawn.position.buffer)}@${drawn.position.offset}/${drawn.position.stride}` : "no bin";
      const world = Array.from(f.subarray(CASTER.WORLD, CASTER.WORLD + 16), (v) => v + 0).join(",");
      rows.push({
        key: `${world} | ${binned} | ${flags & ~CASTER_FLAGS.MOVER} | ${materials.get(words[CASTER.MATERIAL]!) ?? words[CASTER.MATERIAL]} | v${words[CASTER.VERSION]} | l${words[CASTER.MIN_LEVEL]}`,
        mover: (flags & CASTER_FLAGS.MOVER) !== 0,
        box: [...f.subarray(CASTER.BOX_MIN, CASTER.BOX_MIN + 3), ...f.subarray(CASTER.BOX_MAX, CASTER.BOX_MAX + 3)],
      });
      if (draw && drawn) expect(drawn.pool, "a mover's bin draws into the composite pool, a still caster's into the static one").toBe(flags & CASTER_FLAGS.MOVER ? "composite" : "static");
    }
    let coreSources = 0, others = 0;
    for (const mesh of this.casters) {
      if (!mesh.isEnabled()) continue;
      if (mesh.name.endsWith(":casters")) coreSources++;
      else others++;
    }
    const shot: Shot = { rows, boxes: this.boxes, uploads: this.uploads, walks: this.walks, coreSources, others };
    this.boxes = [];
    this.uploads = this.walks = 0;
    return shot;
  }
}

/** What two runs' frames differ in, by kind. */
interface Tally {
  rows: number;
  /** Rows whose box is the core's, rounded outwards (R47). */
  rounded: number;
  /** Rows the switch-on run keeps a mover where the switch-off run's walk forgot the motion: the frame and the place. */
  keptMoving: string[];
  /** Rows still in the switch-on run and a mover in the switch-off run: the frame and the place. */
  wentStill: string[];
  /** Boxes only the switch-on run dirtied, in a frame its sources changed hands. */
  handed: number;
  /** Frames whose rows are the same in both runs, and of those the ones whose dirty boxes were compared. */
  sameFrames: number;
  boxFrames: number;
  boxes: number;
  different: string[];
}
const tallyOf = (): Tally => ({ rows: 0, rounded: 0, keptMoving: [], wentStill: [], handed: 0, sameFrames: 0, boxFrames: 0, boxes: 0, different: [] });

/**
 * The seeded scene's renderers that move, by place: the runner's two (x −1 and −0.75, every frame) and the wanderer
 * (y 0, z 6: its first eight frames, and a mover for its settle time after).
 */
const MOVES = /^frame \d+ at (-1|-0\.75),0,|^frame \d+ at [-\d.]+,0,6$/;

/** Whether box `outer` (from `at`) contains `inner` and is within a millionth of its size and place of it. */
function contains(outer: readonly number[], inner: readonly number[], at = 0): boolean {
  for (let k = 0; k < 3; k++) {
    const slack = 2e-6 * (1 + Math.abs(inner[at + k]!) + Math.abs(inner[at + 3 + k]!));
    if (!(outer[at + k]! <= inner[at + k]! && outer[at + k]! >= inner[at + k]! - slack)) return false;
    if (!(outer[at + 3 + k]! >= inner[at + 3 + k]! && outer[at + 3 + k]! <= inner[at + 3 + k]! + slack)) return false;
  }
  return true;
}

/** One frame of both runs: the rows as a set. True when they are the same but for their boxes' rounding. */
function compareRows(what: string, off: Shot, on: Shot, tally: Tally): boolean {
  const byKey = new Map<string, Row[]>();
  for (const row of on.rows) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row]);
  let same = on.rows.length === off.rows.length;
  if (!same) tally.different.push(`${what}: ${on.rows.length} rows with the switch on, ${off.rows.length} with it off`);
  for (const theirs of off.rows) {
    const candidates = byKey.get(theirs.key);
    // of the rows that are the same but for the mover flag, one that agrees on it first
    const at = candidates ? Math.max(0, candidates.findIndex((row) => row.mover === theirs.mover)) : -1;
    const ours = at < 0 ? undefined : candidates!.splice(at, 1)[0];
    if (!ours) {
      tally.different.push(`${what}: with the switch off only: ${theirs.key}`);
      same = false;
      continue;
    }
    tally.rows++;
    if (!contains(ours.box, theirs.box)) tally.different.push(`${what}: the box ${ours.box.join(",")} is not ${theirs.box.join(",")} rounded outwards (${theirs.key})`);
    else if (ours.box.some((v, k) => v !== theirs.box[k])) tally.rounded++;
    if (ours.mover !== theirs.mover) {
      same = false;
      (ours.mover ? tally.keptMoving : tally.wentStill).push(`${what} at ${theirs.key.split(" | ")[0]!.split(",").slice(12, 15).join(",")}`);
    }
  }
  for (const [key, left] of byKey) if (left.length) tally.different.push(`${what}: with the switch on only: ${key}`);
  if (same) tally.sameFrames++;
  return same;
}

/**
 * One frame of both runs: the dirty boxes as a set, a box of the switch-on run containing its own of the switch-off
 * run. In a frame the sources change `hands` (the table's own walk to the core's rows or back), the switch-on run may
 * dirty more: a source that changes hands is let go and built again, so its casters' boxes are dirtied once.
 */
function compareBoxes(what: string, off: Shot, on: Shot, tally: Tally, hands: boolean): void {
  tally.boxFrames++;
  const left = [...on.boxes];
  for (const theirs of off.boxes) {
    const at = left.findIndex((ours) => ours[0] === theirs[0] && contains(ours, theirs, 1));
    if (at < 0) tally.different.push(`${what}: dirty with the switch off only: ${theirs.join(",")}`);
    else left.splice(at, 1);
    tally.boxes++;
  }
  if (hands) tally.handed += left.length;
  else for (const ours of left) tally.different.push(`${what}: dirty with the switch on only: ${ours.join(",")}`);
}

describe("the virtual shadow maps' caster table from the render core's caster rows (ADR 0827, the proof's task P4c)", () => {
  let rig: Rig | null = null;
  let warnings: string[] = [];

  beforeEach(() => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.join(" ")));
    Assets.addSource(
      Assets.fromObject({
        "scenes/yard.scene.json": { format: "myco.scene@5", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj("Rock")).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "models/tree.obj": `data:text/plain;base64,${Buffer.from(bumpyObj("Tree", 12, 16)).toString("base64")}`,
        "models/tree.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, impostor: IMPOSTOR },
        "models/tree.obj.impostor.json": { ...IMPOSTOR, center: [0, 0, 0], radius: 0.6, roughness: 0.7, metallic: 0, key: "" },
        "models/tree.obj.impostor.color.png": PNG,
        "models/tree.obj.impostor.normal.png": PNG,
        "textures/leaf.png": PNG,
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
        "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" },
        "materials/blue.material.json": { format: "myco.material@1", color: "#0000ff" },
        "materials/solo.material.json": { format: "myco.material@1", color: "#ffff00", instancing: "off" },
        "materials/leaf.material.json": { format: "myco.material@1", color: "#ffffff", texture: "asset:textures/leaf.png", alphaMode: "cutout", alphaCutoff: 0.3 },
      }),
    );
    Graphics.renderCore.extraction = true;
  });
  afterEach(() => {
    rig?.dispose();
    rig = null;
    Graphics.renderCore.extraction = false;
    Graphics.renderCore.casterFeed = false;
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /**
   * The seeded scene, played for `frames` frames in a new rig with the caster feed's switch as `feed(frame)` says:
   * groups that change level and crossfade as the view walks in and out (and are culled past their last level), a
   * renderer that moves for a while and settles, a group that moves every frame through its levels, cutout casters
   * whose texture arrives late, a batch that empties and fills again, a renderer that stops casting and casts again,
   * one whose material changes, one destroyed and one made late; and beside them casters the core has no rows for:
   * renderers whose material batches nothing (one moves), and a mesh the renderer lists itself.
   */
  const play = async (feed: (f: number) => boolean, frames: number, meddle: (f: number) => Rig["meddle"] = () => null, extraction: (f: number) => boolean = () => true): Promise<{ rig: Rig; shots: Shot[] }> => {
    Graphics.renderCore.casterFeed = feed(0);
    rig = await Rig.make();
    const made = rig;
    let seed = 7;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const reds: MeshRenderer[] = [];
    for (let g = 0; g < 14; g++) {
      const x = (next() - 0.5) * 8, z = 1 + next() * 14;
      const kind = g % 4;
      const levels = kind === 1 || kind === 2 ? [0.5, 0.25, 0.12, 0.06, 0.03] : [0.5, 0.2, 0.08];
      const of = group(`group-${g}`, x, z, levels, kind === 0 ? [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }] : kind === 1 ? [{ mesh: TREE }] : kind === 2 ? [{ mesh: ROCK }, { mesh: TREE }] : [{ mesh: ROCK, material: RED }]);
      if (kind === 3) reds.push(...of);
    }
    const loose: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const cube = GameObject.create(`loose-${i}`);
      cube.transform!.position.set((next() - 0.5) * 10, 0, 2 + next() * 10);
      loose.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i < 4 ? GREEN : undefined }));
    }
    // Cast from the second frame: see the wait below.
    const leaves: MeshRenderer[] = [];
    for (let i = 0; i < 3; i++) {
      const leaf = GameObject.create(`leaf-${i}`);
      leaf.transform!.position.set(i - 1, 1, 6);
      leaves.push(leaf.addBehavior(MeshRenderer, { mesh: CUBE, material: LEAF, castShadows: false }));
    }
    const solos: GameObject[] = [];
    for (let i = 0; i < 2; i++) {
      const cube = GameObject.create(`solo-${i}`);
      cube.transform!.position.set(i * 2 - 1, 0, 5);
      cube.addBehavior(MeshRenderer, { mesh: CUBE, material: SOLO });
      solos.push(cube);
    }
    const wanderer = loose[1]!.node;
    const runner = group("runner", -1, 3, [0.5, 0.25, 0.12, 0.06, 0.03], [{ mesh: ROCK }, { mesh: TREE }])[0]!.node.parent!;
    const own = CreateBox("own", { size: 1 }, made.scene);
    own.position.set(2, 0, 4);
    made.extras.push(own);
    const shots: Shot[] = [];
    for (let f = 0; f < frames; f++) {
      const z = f < 40 ? -3 + f * 0.2 : 5 - (f - 40) * 0.25;
      if (f === 1) for (const leaf of leaves) leaf.castShadows = true;
      if (f < 8) wanderer.transform!.position.set(Math.sin(f * 0.3) * 3, 0, 6);
      solos[0]!.transform!.position.set(-1, Math.sin(f * 0.2), 5);
      runner.transform!.position.set(-1, 0, 6 + 5 * Math.sin(f * 0.17));
      if (f === 20) for (const r of reds) r.enabled = false;
      if (f === 45) for (const r of reds) r.enabled = true;
      if (f === 24) loose[3]!.castShadows = false;
      if (f === 52) loose[3]!.castShadows = true;
      if (f === 26) loose[0]!.material = BLUE;
      if (f === 30) {
        GameObject.destroy(loose[2]!.node);
        made.feature.release(loose[2]!); // as the renderer's feature set does for a destroyed component
      }
      if (f === 50) {
        const late = GameObject.create("late");
        late.transform!.position.set(1, 0, 7);
        late.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
      if (f === 14) {
        // the cutout's texture reaches the GPU (a WebGPU engine's texture has a hardware view)
        for (const texture of made.scene.textures) {
          const internal = texture.getInternalTexture();
          if (!internal) continue;
          internal.isReady = true;
          (internal as unknown as { _hardwareTexture: unknown })._hardwareTexture = { view: { label: `view of ${texture.name}` } };
        }
      }
      Graphics.renderCore.casterFeed = feed(f);
      Graphics.renderCore.extraction = extraction(f);
      made.meddle = meddle(f);
      const shot = [viewAt("a/camera", 0, z)];
      await made.step(shot.map((visibility) => ({ view: viewFor(null), camera: null, visibility, result: null })), shot);
      shots.push(made.read());
      // The cutout material is given its texture when the file is read, some turns after the material is made. The
      // caster table reads a part's texture when it builds the part (and a pass's source is the same mesh whoever
      // lists it), so both runs wait for it here, before the cutout renderers cast (the second frame).
      if (f === 0) for (let turn = 0; turn < 200 && !made.scene.materials.some((m) => !!(m as { albedoTexture?: unknown }).albedoTexture); turn++) await new Promise((done) => setTimeout(done, 0));
    }
    return { rig: made, shots };
  };

  /**
   * Both runs' frames compared; the dirty boxes on the frames whose rows, and the frame before's, are the same.
   * `hands` names the frames (from 1) in which the switch-on run's sources change hands.
   */
  const compare = (off: Shot[], on: Shot[], tally: Tally, hands: readonly number[] = []): void => {
    let before = true;
    for (let f = 0; f < off.length; f++) {
      const same = compareRows(`frame ${f + 1}`, off[f]!, on[f]!, tally);
      if (same && before) compareBoxes(`frame ${f + 1}`, off[f]!, on[f]!, tally, hands.includes(f + 1));
      before = same;
    }
  };

  it("holds and dirties, with the switch on, what it holds and dirties with it off: every caster of a seeded scene, 90 frames", async () => {
    const off = await play(() => false, 90);
    expect(off.shots.every((shot) => shot.walks === 0), "switch off: no source's casters are the core's rows").toBe(true);
    off.rig.dispose();
    rig = null;
    const on = await play(() => true, 90);
    const tally = tallyOf();
    compare(off.shots, on.shots, tally, [3]);
    expect([...new Set(tally.different.map((d) => d.split(":")[0]))].join(" ")).toEqual("");
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(on.rig.refused).toBe(0);
    // From the third frame every casters pass's source has its casters from the core's rows, and nothing else of the
    // list has. The host is made after the first and plans the second, but the batch feed learns of it in that frame,
    // so the mesh feature lists the second itself, and the sources hold its own entries, not the core's run.
    expect([on.shots[0]!.walks, on.shots[1]!.walks]).toEqual([0, 0]);
    for (let f = 2; f < 90; f++) expect([f + 1, on.shots[f]!.walks], `frame ${f + 1}: the sources fed by the core's rows`).toEqual([f + 1, on.shots[f]!.coreSources]);
    expect(on.shots[40]!.coreSources).toBeGreaterThan(4);
    // what the core has no rows for: two renderers whose material batches nothing, and the renderer's own mesh
    expect(on.shots.slice(2).every((shot) => shot.others === 3)).toBe(true);
    expect(tally.rows).toBeGreaterThan(3000);
    expect(tally.rounded).toBeGreaterThan(500);
    // The named difference, and only on the scene's moving renderers: one that moved in a frame its source was new,
    // its source's count changed or it changed level is a first sight to the table's own walk, so still for a frame
    // and with its settle time forgotten; the core's rows keep it a mover. Its pages are composed either way.
    expect(tally.keptMoving.filter((kept) => !MOVES.test(kept))).toEqual([]);
    expect(tally.keptMoving.length).toBeLessThan(20);
    // The other way, only in the third frame, when the casters pass's sources change hands (the table's own walk had
    // them before): a caster that moves is a first sight to the core's rows' holder; its place in the static pool is
    // dirtied when it moves on.
    expect(tally.wentStill.filter((still) => !/^frame 3 /.test(still) || !MOVES.test(still))).toEqual([]);
    expect(tally.sameFrames).toBeGreaterThan(80);
    expect(tally.boxFrames).toBeGreaterThan(70);
    expect(tally.boxes).toBeGreaterThan(700);
    // never more rows written than the table's own walk writes
    for (let f = 3; f < 90; f++) expect(on.shots[f]!.uploads, `frame ${f + 1}: rows written`).toBeLessThanOrEqual(off.shots[f]!.uploads);
  }, 240_000);

  it("follows every mesh itself in a frame the core cut short or refused, and takes the core's rows again the frame after, with no row of one left beside the other's", async () => {
    // Frames 2 to 8, the host's first: the test's feed leaves room for three caster rows, so the caster rows are cut
    // short while the batch feed's lists are whole (a capacity never goes down, so only a host's first frames can be
    // short of room): the sources are the core's and the table walks them itself. Frames 31 to 33: the core refuses
    // the frame and the mesh feature lists it itself, into the same casters pass's sources, which the table walks.
    const meddle = (f: number): Rig["meddle"] =>
      f < 8
        ? (capacities) => void (capacities.casters = 3)
        : f >= 30 && f < 33
          ? (capacities, settings) => void (settings.viewCount = capacities.views + 4)
          : null;
    const off = await play(() => false, 60, meddle);
    off.rig.dispose();
    rig = null;
    const on = await play(() => true, 60, meddle);
    const tally = tallyOf();
    // frame 9: the sources the table walked itself while the rows were cut short become the core's; frames 31 and 34:
    // they become the table's, and the core's again
    compare(off.shots, on.shots, tally, [9, 31, 34]);
    expect(tally.different.slice(0, 5)).toEqual([]);
    // A source that changes hands is a first sight to the taker: in the refused frames the table's walk does not know
    // that the wanderer is settling (the switch-off run's walk, which kept the source, does), and after them it is
    // the core's rows that know. Only on the scene's moving renderers, and the other way only in the refused frames.
    expect(tally.keptMoving.filter((kept) => !MOVES.test(kept))).toEqual([]);
    expect(tally.wentStill.filter((still) => !/^frame 3[123] /.test(still) || !MOVES.test(still))).toEqual([]);
    expect(tally.handed).toBeGreaterThan(0);
    const fed = (f: number): [number, boolean, boolean] => [f, on.shots[f - 1]!.coreSources > 0, on.shots[f - 1]!.walks > 0];
    // cut short: the core's sources, walked by the table; then the core's rows
    expect([fed(3), fed(8), fed(9), fed(10)]).toEqual([[3, true, false], [8, true, false], [9, true, true], [10, true, true]]);
    // refused: the feature's lists in the same sources, walked by the table; then the core's rows again
    expect([fed(30), fed(31), fed(32), fed(33), fed(34)]).toEqual([[30, true, true], [31, true, false], [32, true, false], [33, true, false], [34, true, true]]);
    for (let f = 9; f <= 60; f++) if (f < 31 || f > 33) expect([f, on.shots[f - 1]!.walks]).toEqual([f, on.shots[f - 1]!.coreSources]);
    // every frame before the refused ones (after them the wanderer's flag differs, as said above)
    expect(tally.sameFrames).toBeGreaterThan(28);
    expect(tally.rows).toBeGreaterThan(1500);
  }, 240_000);

  it("changes hands when the switch is flipped mid-run, on and off and on again, the rows the same as with it off throughout", async () => {
    const flipped = (f: number): boolean => (f >= 20 && f < 50) || f >= 70;
    const off = await play(() => false, 90);
    off.rig.dispose();
    rig = null;
    const on = await play(flipped, 90);
    const tally = tallyOf();
    compare(off.shots, on.shots, tally, [21, 51, 71]);
    expect(tally.different.slice(0, 5)).toEqual([]);
    // A source that changes hands is a first sight to the one that takes it, and a caster first seen counts as
    // settled: the core kept no rows while the switch was off, and the table's walk kept nothing of a source it did
    // not walk. So only the scene's moving renderers differ, in their mover flag alone: one that is settling is
    // still at once, and one that moves is still for the frame of the change.
    expect(tally.keptMoving.filter((kept) => !MOVES.test(kept))).toEqual([]);
    expect(tally.wentStill.filter((still) => !MOVES.test(still))).toEqual([]);
    expect(tally.wentStill.filter((still) => /at (-1|-0\.75),0,/.test(still)).map((still) => still.split(" at ")[0])).toEqual(["frame 51", "frame 51"]);
    expect(tally.handed).toBeGreaterThan(0);
    expect(warnings).toEqual([]);
    for (let f = 0; f < 90; f++) expect([f + 1, on.shots[f]!.walks], `frame ${f + 1}`).toEqual([f + 1, flipped(f) ? on.shots[f]!.coreSources : 0]);
    expect(on.shots[25]!.walks).toBeGreaterThan(4);
    expect(on.shots[75]!.walks).toBeGreaterThan(4);
  }, 240_000);

  it("takes no caster rows in a frame the mesh feature listed itself: extraction off after it was on, the caster feed's switch on throughout", async () => {
    // With extraction off the casters pass's sources hold the feature's own lists, in its order, not the core's run:
    // an instance's place in its run names another entry of the source (`MeshBatches.castsThroughClusters` reads its
    // list by that place). So the table follows them itself until extraction is on again.
    const extracting = (f: number): boolean => f < 20 || f >= 50;
    const off = await play(() => false, 70, () => null, extracting);
    off.rig.dispose();
    rig = null;
    const on = await play(() => true, 70, () => null, extracting);
    const tally = tallyOf();
    compare(off.shots, on.shots, tally, [3, 21, 51]);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    for (let f = 2; f < 70; f++) expect([f + 1, on.shots[f]!.walks], `frame ${f + 1}`).toEqual([f + 1, extracting(f) ? on.shots[f]!.coreSources : 0]);
    expect(on.shots[30]!.coreSources).toBeGreaterThan(4);
  }, 240_000);

  it("lets a batch of one go whole when the switch goes off while it moves, and holds it anew when it comes back on", async () => {
    // A batch whose source has one instance (the only renderer of its mesh and material) that moves every frame, beside
    // a batch of several and a still batch of one. While the switch is off the sources the core fills stay in the
    // caster list and the table follows them itself; a holder it kept there would leave the core's row where the
    // mover stood when the switch went off.
    const flipped = (f: number): boolean => f < 14 || f >= 26;
    const run = async (feed: (f: number) => boolean): Promise<Shot[]> => {
      Graphics.renderCore.casterFeed = feed(0);
      const made = (rig = await Rig.make());
      for (let i = 0; i < 4; i++) {
        const cube = GameObject.create(`cube-${i}`);
        cube.transform!.position.set(i - 2, 0, 6);
        cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
      const lone = GameObject.create("lone");
      lone.addBehavior(MeshRenderer, { mesh: CUBE, material: BLUE });
      const still = GameObject.create("still");
      still.transform!.position.set(0, 0, 9);
      still.addBehavior(MeshRenderer, { mesh: CUBE, material: RED });
      const shots: Shot[] = [];
      for (let f = 0; f < 40; f++) {
        lone.transform!.position.set(Math.sin(f * 0.3) * 2, 0, 4);
        Graphics.renderCore.casterFeed = feed(f);
        const shot = [viewAt("a/camera", 0, 0)];
        await made.step(shot.map((visibility) => ({ view: viewFor(null), camera: null, visibility, result: null })), shot);
        shots.push(made.read());
      }
      return shots;
    };
    const off = await run(() => false);
    rig!.dispose();
    rig = null;
    const on = await run(flipped);
    const tally = tallyOf();
    // frame 3: the first whose lists the batch feed applies (`takes no caster rows in a frame the mesh feature listed itself`)
    compare(off, on, tally, [3, 15, 27]);
    expect(tally.different.slice(0, 5)).toEqual([]);
    // the lone mover's flag may differ only on the frames the sources change hands (a first sight to the taker)
    expect([...tally.keptMoving, ...tally.wentStill].filter((d) => !/^frame (3|15|27) /.test(d))).toEqual([]);
    expect(on[1]!.walks).toBe(0);
    for (let f = 2; f < 40; f++) expect([f + 1, on[f]!.walks], `frame ${f + 1}`).toEqual([f + 1, flipped(f) ? 3 : 0]);
    expect(on.slice(2).every((shot) => shot.coreSources === 3 && shot.rows.length === 6)).toBe(true);
  }, 240_000);

  it("writes nothing and allocates nothing in a frame where nothing changed", async () => {
    Graphics.renderCore.casterFeed = true;
    const made = (rig = await Rig.make());
    for (let i = 0; i < 24; i++) {
      const cube = GameObject.create(`cube-${i}`);
      cube.transform!.position.set((i % 6) - 3, 0, 5 + Math.floor(i / 6));
      cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i % 3 === 0 ? RED : GREEN });
    }
    group("rocks", 0, 8, [0.5, 0.2, 0.05], [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }]);
    const shots = [viewAt("a/camera", 0, 0)];
    const views: FeatureView[] = shots.map((visibility) => ({ view: viewFor(null), camera: null, visibility, result: null }));
    for (let f = 0; f < 6; f++) await made.step(views, shots);
    made.read();
    made.frame(views, shots);
    const first = made.read();
    expect([first.rows.length, first.coreSources, first.walks, first.others]).toEqual([26, 3, 3, 0]);
    for (let f = 0; f < 40; f++) made.frame(views, shots);
    const steady = made.read();
    expect([steady.uploads, steady.boxes.length, steady.walks]).toEqual([0, 0, 40 * 3]);
    // Everything of the adapter and the core's host, but what is neither the caster feed's nor the caster table's:
    // the view rows' `prepare` empties and refills its lists, and the core's clock boxes the time it reads.
    const allocated = await allocationsIn(
      /render\/(babylon|core|vsm)\//,
      () => {
        for (let f = 0; f < 240; f++) made.frame(views, shots);
      },
      { tries: 40, ignore: /coreViewRows\.ts:prepare:|myco_render\.js:__wbg_now_/ },
    );
    expect(allocated).toEqual([]);
    const after = made.read();
    expect([after.uploads, after.boxes.length]).toEqual([0, 0]);
    expect(after.walks, "every sampled frame's casters were the core's rows").toBeGreaterThanOrEqual(240 * 3);
    expect(warnings).toEqual([]);
  }, 240_000);
});

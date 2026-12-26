/**
 * The frame graph's shadow maps (ADR 0053, 0688; part of the frame graph, ADR 0693): a task per shadow-casting light,
 * shared by every camera (a plain map, or cascades following the first camera), its filter and bias, and each cascade's
 * caster culling (ADR 0542 §3, `shadowCulling.ts`). Cluster meshes cast into the cascades from their own culling
 * (ADR 0781 §7, `clusterShadows.ts`).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { FrameGraphCascadedShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/csmShadowGeneratorTask.js";
import { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import { LightConstants } from "@babylonjs/core/Lights/lightConstants.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import type { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Graphics } from "../Graphics";
import { biasCascadesByTexel, type CascadedGenerator } from "./cascadeBias";
import { CascadeCache, CasterWatch } from "./cascadeCache";
import { clusterShadowsOf, type ClusterShadowCascades } from "./clusterShadows";
import { coreCascadeSeamsOf } from "./coreFeeds";
import "./cascadesGuard";
import "./shadowReadiness"; // a caster's shadow draw that is the same as last frame's skips Babylon's define rebuild
import { LocalCasters, localShadowFrame, type LocalBatchCasters } from "./localShadows";
import { CASCADE_BLEND, CASCADE_LAMBDA } from "../lights/cascadedLights";
import { Refill } from "./refill";
import { fadeShadows } from "./lodFadeShadows";
import { drawTakesPart } from "./queues";
import { cascadeCasterList, type CascadeExpander, type CasterSize, type CustomRenderList, type ShadowedView } from "./shadowCulling";

/** A light that can cast shadows: its shadow map. */
export interface ShadowRequest {
  light: IShadowLight;
  /**
   * Whether the map is drawn this frame: false for a Light that's off (ADR 0699). Its map stays, undrawn (the task's
   * empty pass), so the materials it lights keep their shadow variant and turning it on recompiles nothing.
   */
  drawn: boolean;
  /** Cascades (directional only), following the first camera. */
  cascaded: boolean;
  mapSize: number;
  numCascades: number;
  shadowMaxZ: number;
  /** ADR 0688: the filter (`pcss` only where the tier has soft shadows, `render/lights/lightRules.ts`) and PCF's kernel. */
  filter: "pcf" | "pcss";
  kernel: "low" | "medium" | "high";
  /** The light's depth and normal bias. */
  bias: number;
  normalBias: number;
  /** PCSS: the light's size as a share of the shadow map (`pcssLightSizeUV`); 0 with PCF. */
  lightSizeUV: number;
  /** ADR 0710: a directional light's casters need a radius over distance from the camera of at least this (0: any). */
  casterThreshold: number;
}

/** ADR 0779 §4: whether a submesh's draw casts a shadow (opaque, cutout, and transparent with `depthPrepass`). */
const castsShadow = (subMesh: SubMesh): boolean => {
  const material = subMesh.getMaterial();
  return !material || drawTakesPart(subMesh.getMesh(), material, "castShadows");
};

/** Adds light `i`'s shadow map task to `graph`, drawing `casters`; cascades follow `camera`. */
export function addShadowTask(graph: FrameGraph, s: ShadowRequest, i: number, camera: TargetCamera, casters: FrameGraphObjectList, seams = false): FrameGraphShadowGeneratorTask {
  const task = s.cascaded ? new FrameGraphCascadedShadowGeneratorTask(`shadow${i}`, graph) : new FrameGraphShadowGeneratorTask(`shadow${i}`, graph);
  task.light = s.light;
  task.camera = camera;
  task.objectList = casters;
  task.mapSize = s.mapSize;
  shadowFilter(task, s);
  // ADR 0779 §4: transparent surfaces with `depthPrepass` cast shadows (the generator's transparent list, which
  // `castsShadow` narrows to them); the rest of the transparent draws don't, as before. Dithered by their alpha
  // (Babylon's soft transparent shadow: the alpha texture times the material's alpha), so clear texels cast none; opaque
  // and cutout draws are as before.
  task.transparencyShadow = true;
  task.enableSoftTransparentShadow = true;
  if (task instanceof FrameGraphCascadedShadowGeneratorTask) {
    task.numCascades = s.numCascades;
    task.stabilizeCascades = true;
    task.lambda = CASCADE_LAMBDA;
    task.cascadeBlendPercentage = CASCADE_BLEND;
    task.shadowMaxZ = s.shadowMaxZ;
  }
  if (seams && task instanceof FrameGraphCascadedShadowGeneratorTask) {
    // Task P7b (ruling R49): the render core's seams around the task, while the engine shares its device with the core.
    const scene = s.light.getScene();
    graph.addTask(new CascadeSeamTask(`shadow${i}_core0`, graph, () => {
      const generator = (task as unknown as { _shadowGenerator?: object })._shadowGenerator;
      if (generator) coreCascadeSeamsOf(scene)?.before(generator);
    }));
    graph.addTask(task);
    graph.addTask(new CascadeSeamTask(`shadow${i}_core1`, graph, () => coreCascadeSeamsOf(scene)?.after()));
    return task;
  }
  graph.addTask(task);
  return task;
}

/** The CPU time of an engine's render core seams since the frame's statistics last read it (ms; ADR 0831). */
export interface SeamTime {
  ms: number;
}

/** By engine: its seams' time, a record made once (the cascade feed adds to it; the renderer's frame stats take it). */
const seamTimes = new WeakMap<object, SeamTime>();

/** The record `engine`'s seams add their time to (`coreCascades.ts`), made on the first call. */
export function seamTimeOf(engine: object): SeamTime {
  let time = seamTimes.get(engine);
  if (!time) seamTimes.set(engine, (time = { ms: 0 }));
  return time;
}

/**
 * The CPU time of `engine`'s render core seams since the last call (ms; ADR 0831, `FrameStats.coreSeamMs`), and clears
 * it: 0 when no seam ran, and for an engine whose core never loaded. Allocates nothing.
 */
export function takeCoreSeamMs(engine: object): number {
  const time = seamTimes.get(engine);
  if (!time) return 0;
  const ms = time.ms;
  time.ms = 0;
  return ms;
}

/**
 * A task of the frame graph that runs `run` (the render core's cascade seams, `coreCascades.ts`) in its place in the
 * graph, before Babylon opens the task's debug group: the seam's flush makes Babylon record work it held until its next
 * flush (the GPU culling's kernels, `gpuDraws.ts`), and inside the group the pass timer (ADR 0825) would name that work
 * for the seam (`shadow0_core0 / mycoCull`, counted as a shadow pass). Outside it each pass is named by its own label:
 * `mycoCull` for the culling, `cascades/casters` for the core's passes.
 */
class CascadeSeamTask extends FrameGraphTask {
  private failed = false;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly run: () => void,
  ) {
    super(name, graph);
    this.onBeforeTaskExecute.add(() => {
      try {
        this.run();
      } catch (err) {
        if (!this.failed) console.error("[myco] a render core cascade seam failed; Babylon's shadow task draws on:", err);
        this.failed = true;
      }
    });
  }

  record(): void {
    // The task's passes do nothing: the seam has run (above) by the time they do.
    this._frameGraph.addPass(this.name).setExecuteFunc(() => {});
    this._frameGraph.addPass(this.name + "_disabled", true).setExecuteFunc(() => {});
  }
}

/**
 * Each frame: every light's filter and bias, its cascades' reach, and each cascade's casters (only those that reach it,
 * compacted by `expander`'s casters that stand for many); a point or spot light's map is drawn only when it changed
 * (`localShadows.ts`), its casters that stand for many by their instances within its reach (ADR 0821 gap 23). `oneView`: only the camera the cascades follow reads them this frame, so a caster whose shadow
 * can't fall in its view is left out (ADR 0733). `castersChanged`: the casters' list changed since the render core's
 * cascades read it earlier in the frame (`prepareCascades`), so a cascaded map's casters are read again.
 */
export function updateShadowTasks(tasks: readonly FrameGraphShadowGeneratorTask[], shadows: readonly ShadowRequest[], expander: () => CascadeExpander | null, drawUndrawn = false, oneView = false, castersChanged = false): void {
  // An indexed loop and lists kept from frame to frame: nothing here allocates on a steady frame (CPU pass 3).
  let read: readonly AbstractMesh[] | null = null; // the list `localCasters` holds
  let news: BatchNews | null = null; // the expander's news of this frame, read once (it tells its changes once)
  for (let i = 0; i < shadows.length; i++) {
    const s = shadows[i]!;
    const task = tasks[i];
    const frame = s.light.getScene().getEngine().frameId;
    // ADR 0699: a Light that's off keeps its map, undrawn; drawn anyway while the warm-up draws (`drawUndrawn`), so the
    // shadow-depth variants of every light type compile with the rest, as Unreal precaches them.
    let drawn = s.drawn || drawUndrawn;
    // ADR 0702: a point or spot light's map draws its casters within reach, and only when one of them or the light changed.
    if (drawn && task && !(task instanceof FrameGraphCascadedShadowGeneratorTask) && task.shadowGenerator && task.objectList?.meshes) {
      if (read !== task.objectList.meshes) localCasters.read((read = task.objectList.meshes));
      // ADR 0781 wave 5: the scene's cluster casters drawn into the map too, when they can be (`clusterShadows.ts`).
      const clusters = clusterShadowsOf(s.light.getScene());
      news ??= newsOf(expander(), frame, true);
      drawn = localShadowFrame(task.shadowGenerator as ShadowGenerator, s.light, localCasters, drawUndrawn, clusters, news) || drawUndrawn;
    }
    if (task && task.disabled === drawn) task.disabled = !drawn;
    if (task) shadowFilter(task, s); // ADR 0688
    // The generator is built when its task records (again when its map changes): it draws only the draws that cast.
    const generator = task?.shadowGenerator as ShadowGenerator | undefined;
    if (generator && generator.customAllowRendering !== castsShadow) generator.customAllowRendering = castsShadow;
    // ADR 0542 §4: casters in a crossfade dither as on screen (once per generator).
    if (generator) fadeShadows(generator);
    if (task instanceof FrameGraphCascadedShadowGeneratorTask) {
      const generator = (task as unknown as { _shadowGenerator?: CascadedShadowGenerator })._shadowGenerator;
      if (!generator || !task.objectList?.meshes) continue;
      // What the render core's cascades did ahead in this frame (`prepareCascades`) is not done again.
      prepareCascades(task, s, expander, drawUndrawn, oneView, false, castersChanged);
      const clusterShadows = clusterShadowsOf(generator.getLight().getScene());
      if (clusterShadows) {
        const eye = task.camera?.globalPosition;
        if (eye) eye.toArray(eyeAt);
        // The error at one shadow texel, over the tier's LOD bias as the camera views' (`meshes.ts`); ADR 0710's threshold
        // from the camera, as the classic casters'.
        // Handed over in a kept object (W1-A): as numbers they were boxed whenever V8 didn't inline `follow`.
        followSettings.pixelError = 1 / Math.max(Graphics.tier.lodBias, 1e-3);
        followSettings.minSize = s.casterThreshold;
        clusterShadows.follow(generator as unknown as ClusterShadowCascades, eye ? eyeAt : null, followSettings, cacheOf(generator));
      }
    } else if (task?.shadowGenerator && s.light.getTypeID() === LightConstants.LIGHTTYPEID_DIRECTIONALLIGHT) {
      cullDirectional(task.shadowGenerator as ShadowGenerator, expander, sizeFor(task, s));
    }
  }
}

const localCasters = new LocalCasters();

/**
 * An expander's news of a frame (ADR 0821 gap 23), read once: it tells where its still casters changed only once, and
 * both the cascades' cache and every point and spot light's map need to hear it.
 */
class BatchNews implements LocalBatchCasters {
  private readonly changed = new Refill<number>();
  private readonly moved = new Refill<number>();
  /** What the frame's late read added to `changes` (`more`): told to a cascade cache that heard the early read. */
  readonly late = new Refill<number>();
  serial = -1;
  /** The engine frame it was read in, and whether it was read again late in that frame (`more`). */
  frame = -1;
  readLate = false;

  constructor(readonly expander: CascadeExpander) {}

  get changes(): readonly number[] {
    return this.changed.items;
  }

  get movers(): readonly number[] {
    return this.moved.items;
  }

  read(): this {
    this.serial++;
    this.changed.begin();
    this.expander.changes(this.changed);
    this.changed.end();
    this.late.begin();
    this.late.end();
    this.moved.begin();
    this.expander.movingBoxes(this.moved);
    this.moved.end();
    return this;
  }

  /**
   * The frame read again, as its shadow maps are about to draw: what the expander noted since the first read is added
   * to `changes` (and kept in `late`), and where its movers stand is read anew. A frame whose first read came before
   * the expander's lists were made (the render core's frame runs while the mesh feature lists its views, with
   * `Graphics.renderCore.extraction` on) hears the rest of its news here. The serial stays: it counts frames, and a
   * point or spot light's map that finds it two ahead of the one it saw takes the frame between as missed and draws
   * every face again (task P7f: every local map, every frame the render core's cascades read ahead).
   */
  more(): this {
    const at = this.changed.count;
    this.expander.changes(this.changed);
    const items = this.changed.end();
    this.late.begin();
    for (let i = at; i < items.length; i++) this.late.push(items[i]!);
    this.late.end();
    this.moved.begin();
    this.expander.movingBoxes(this.moved);
    this.moved.end();
    return this;
  }
}
const batchNews = new WeakMap<CascadeExpander, BatchNews>();

/**
 * This frame's news of `expander` (engine frame `frame`), read the first time it is asked for in the frame; null without
 * one. `late`: asked as the shadow maps draw, after the frame's lists were made: a frame read earlier is read again
 * then, once (`BatchNews.more`).
 */
function newsOf(expander: CascadeExpander | null, frame: number, late = false): BatchNews | null {
  if (!expander) return null;
  let news = batchNews.get(expander);
  if (!news) batchNews.set(expander, (news = new BatchNews(expander)));
  if (news.frame === frame) {
    if (!late || news.readLate) return news;
    news.readLate = true;
    return news.more();
  }
  news.frame = frame;
  news.readLate = late;
  return news.read();
}
/**
 * By scene: where still casters changed this frame (ADR 0741), refilled in place, and the engine frame it was read in;
 * and what changed after a read ahead of the maps' draw (`late`), read once as they draw, and the frame it was read in.
 */
const changes = new WeakMap<object, { readonly changed: Refill<number>; at: number; readonly late: Refill<number>; lateAt: number }>();
/** The engine frame each cache was told of the frame in (`CascadeCache.update`), and told what came late in it. */
const updatedAt = new WeakMap<CascadeCache, number>();
const lateTold = new WeakMap<CascadeCache, number>();

/** What the render core's cascades take of a cascaded map's frame (task P7b; `coreCascades.ts`). */
export interface CascadeFrame {
  readonly generator: CascadedShadowGenerator;
  readonly cache: CascadeCache;
  /** Each cascade's first draw (`CascadeCache.decide`). */
  readonly decisions: readonly ("all" | "still" | "nothing")[];
  /** The small-caster rule the cascades cull by (ADR 0710), or null: every caster casts. */
  readonly size: CasterSize | null;
  /** The one camera that reads the map and the way the light shines, when only one does (ADR 0733), else null. */
  readonly view: ShadowedView | null;
  /** Whether the scene's cluster casters draw into the map (ADR 0781 §7): casters drawn through clusters are left out. */
  readonly clustered: boolean;
}
const cascadeFrames = new WeakMap<CascadedShadowGenerator, { -readonly [K in keyof CascadeFrame]: CascadeFrame[K] }>();

/**
 * A cascaded task's frame up to its draw, done once a frame (rulings R49, R50): where still casters changed, told to
 * the map's cache; the caster lists' size and view; the cascades fitted (`CascadeCache.fit`) and what each draws first
 * decided (`CascadeCache.decide`). The render core's cascades call it before the core plans (`coreCascades.ts`),
 * `updateShadowTasks` after; whichever comes first in a frame does it, and the other finds it done. The last two
 * steps only with `ahead` (the core's call): without the core they happen as the map draws, as before. Returns what
 * the core's cascades read, or null without `ahead`, when the map keeps no cascades (no WebGPU) or has no generator
 * or map yet.
 *
 * **Done ahead, then told the rest.** With `Graphics.renderCore.extraction` on, the core's frame (and this call with
 * it) runs while the mesh feature lists its views, before the expander's lists say where still casters changed this
 * frame. The call without `ahead` then reads what came since (the expander's news read again, the casters read again
 * when `castersChanged`) and tells the cache, which decides again each cascade it makes stale (`CascadeCache.update`).
 */
export function prepareCascades(task: FrameGraphCascadedShadowGeneratorTask, s: ShadowRequest, expander: () => CascadeExpander | null, drawUndrawn: boolean, oneView: boolean, ahead = true, castersChanged = false): CascadeFrame | null {
  task.shadowMaxZ = s.shadowMaxZ;
  const generator = (task as unknown as { _shadowGenerator?: CascadedShadowGenerator })._shadowGenerator;
  const casters = task.objectList?.meshes;
  if (!generator || !casters) return null;
  const scene = generator.getLight().getScene();
  const frame = scene.getEngine().frameId;
  const cache = cacheOf(generator);
  // ADR 0781 §7: the scene's cluster casters, drawn into each cascade from their own culling (`clusterShadows.ts`).
  const clusterShadows = clusterShadowsOf(scene);
  if (cache) {
    let seen = changes.get(scene);
    if (!seen) changes.set(scene, (seen = { changed: new Refill<number>(), at: -1, late: new Refill<number>(), lateAt: -1 }));
    if (seen.at !== frame) {
      seen.at = frame;
      const changed = seen.changed;
      changed.begin();
      const news = newsOf(expander(), frame, !ahead);
      if (news) for (let j = 0, list = news.changes; j < list.length; j++) changed.push(list[j]!);
      watchOf(casters).read(casters, expander(), changed);
      clusterShadows?.changes(changed);
      changed.end();
      if (!ahead) {
        // Read as the maps draw: nothing comes later in this frame.
        seen.lateAt = frame;
        seen.late.begin();
        seen.late.end();
      }
    }
    if (!ahead && seen.lateAt !== frame) {
      // Read ahead in this frame, maybe before the frame's lists were made (with `Graphics.renderCore.extraction` on
      // the render core's frame, and this call with it, runs while the mesh feature lists its views): what changed since.
      seen.lateAt = frame;
      const late = seen.late;
      late.begin();
      const news = newsOf(expander(), frame, true);
      if (news) for (let j = 0, list = news.late.items; j < list.length; j++) late.push(list[j]!);
      if (castersChanged) watchOf(casters).read(casters, expander(), late, true);
      clusterShadows?.changes(late);
      late.end();
    }
    const settings = settingsOf(task, s);
    if (updatedAt.get(cache) !== frame) {
      updatedAt.set(cache, frame);
      lateTold.set(cache, ahead ? -1 : frame);
      cache.whole = drawUndrawn;
      cache.update(seen.changed.items, settings);
      if (!ahead && seen.late.items.length) cache.update(seen.late.items, settings);
    } else if (!ahead && lateTold.get(cache) !== frame) {
      // Told ahead in this frame: the cache hears the rest now, and decides again each cascade it makes stale. The
      // core's seam then finds a decision unlike the one its rows were written for, and the frame is Babylon's
      // (`coreCascades.ts`'s fallback rule).
      lateTold.set(cache, frame);
      if (seen.late.items.length) cache.update(seen.late.items, settings);
    }
  }
  const size = sizeFor(task, s);
  const camera = oneView && !drawUndrawn ? task.camera : null;
  cullCascades(generator, casters, cache, expander, size, camera);
  // Only the core's cascades fit and decide ahead: without them both happen as the map draws, as they always have.
  if (!ahead || !cache || !generator.getShadowMap()) return null;
  cache.fit();
  let out = cascadeFrames.get(generator);
  if (!out) cascadeFrames.set(generator, (out = { generator, cache, decisions: [], size: null, view: null, clustered: false }));
  out.cache = cache;
  out.decisions = cache.decide();
  out.size = size;
  out.view = cascadeLists.get(generator)?.view ?? null;
  out.clustered = clusterShadows?.drawsInto(generator as unknown as ClusterShadowCascades) ?? false;
  return out;
}

/** What else a cascaded map is drawn with, as the cache compares it; the text made again only when a value changes. */
interface DrawnWith {
  bias: number;
  normalBias: number;
  kernel: string;
  threshold: number;
  text: string;
}
const drawnWith = new WeakMap<FrameGraphShadowGeneratorTask, DrawnWith>();

function settingsOf(task: FrameGraphShadowGeneratorTask, s: ShadowRequest): string {
  let w = drawnWith.get(task);
  if (w && w.bias === s.bias && w.normalBias === s.normalBias && w.kernel === s.kernel && w.threshold === s.casterThreshold) return w.text;
  if (!w) drawnWith.set(task, (w = { bias: 0, normalBias: 0, kernel: "", threshold: 0, text: "" }));
  w.bias = s.bias;
  w.normalBias = s.normalBias;
  w.kernel = s.kernel;
  w.threshold = s.casterThreshold;
  w.text = `${s.bias}|${s.normalBias}|${s.kernel}|${s.casterThreshold}`;
  return w.text;
}
/** The camera's place, handed to the cluster shadows' culling (ADR 0710). */
const eyeAt = new Float32Array(3);
/** What `ClusterShadows.follow` culls by, set each frame (`ClusterShadowFollow`). */
const followSettings = { minSize: 0, pixelError: 1 };

/** Each cascaded generator's cache (ADR 0741), and what follows each renderer's casters. */
const caches = new WeakMap<CascadedShadowGenerator, CascadeCache>();
const watches = new WeakMap<readonly AbstractMesh[], CasterWatch>();

function cacheOf(generator: CascadedShadowGenerator): CascadeCache | null {
  let cache = caches.get(generator);
  if (cache) return cache;
  if (!CascadeCache.supported(generator.getLight().getScene().getEngine())) return null;
  caches.set(generator, (cache = new CascadeCache(generator)));
  return cache;
}

function watchOf(casters: readonly AbstractMesh[]): CasterWatch {
  let watch = watches.get(casters);
  if (!watch) watches.set(casters, (watch = new CasterWatch()));
  return watch;
}

/** ADR 0710: the camera's place and the light's caster threshold, or null when every caster casts. */
function sizeFor(task: FrameGraphShadowGeneratorTask, s: ShadowRequest): CasterSize | null {
  const camera = task.camera;
  if (!(s.casterThreshold > 0) || !camera) return null;
  const sizes = (casterSizes.get(task) ?? casterSizes.set(task, { x: 0, y: 0, z: 0, threshold: 0 }).get(task))!;
  const p = camera.globalPosition;
  sizes.x = p.x;
  sizes.y = p.y;
  sizes.z = p.z;
  sizes.threshold = s.casterThreshold;
  return sizes;
}

const casterSizes = new WeakMap<FrameGraphShadowGeneratorTask, CasterSize>();

/**
 * A light's shadow filter and bias (ADR 0688), at build and each frame: the task hands each value to its generator
 * as it changes (a filter change recompiles the lit materials, not the graph), and nothing when it doesn't.
 */
function shadowFilter(task: FrameGraphShadowGeneratorTask, s: ShadowRequest): void {
  const pcss = s.filter === "pcss";
  task.filter = pcss ? ShadowGenerator.FILTER_PCSS : ShadowGenerator.FILTER_PCF;
  task.filteringQuality = pcss || s.kernel === "medium" ? ShadowGenerator.QUALITY_MEDIUM : s.kernel === "high" ? ShadowGenerator.QUALITY_HIGH : ShadowGenerator.QUALITY_LOW;
  // Handed over only when changed: a fractional number passed to a setter is boxed, a small allocation every frame.
  if (task.bias !== s.bias) task.bias = s.bias;
  if (task.normalBias !== s.normalBias) task.normalBias = s.normalBias;
  const generator = task.shadowGenerator;
  if (pcss && generator && generator.contactHardeningLightSizeUVRatio !== s.lightSizeUV) generator.contactHardeningLightSizeUVRatio = s.lightSizeUV;
  // Each cascade's normal bias grows with its texel (a far cascade's lit ground shadowed itself in bands).
  if (task instanceof FrameGraphCascadedShadowGeneratorTask && task.shadowGenerator) biasCascadesByTexel(task.shadowGenerator as unknown as CascadedGenerator, s, pcss ? "medium" : s.kernel);
}

/** Each directional shadow generator's caster list, per cascade (see `shadowCulling.ts`), and the size it culls by. */
interface CasterList {
  list: CustomRenderList;
  size: CasterSize | null;
  view: ShadowedView | null;
  /** The view `view` points to while there is one, set in place each frame. */
  readonly viewed: ShadowedView;
}
const cascadeLists = new WeakMap<ShadowGenerator, CasterList>();

/**
 * Draw into each cascade only the casters that reach it. The task makes its generator when built and
 * may make a new one when its settings change, so this checks every frame (a map lookup). The list and what it
 * reads are made with the generator's first frame; later frames set its size and view in place.
 */
function cullCascades(generator: CascadedShadowGenerator, casters: readonly AbstractMesh[], cache: CascadeCache | null, expander: () => CascadeExpander | null, size: CasterSize | null, camera: Camera | null): void {
  const map = generator.getShadowMap();
  if (!map) return;
  const entry = cascadeLists.get(generator) ?? cascadedList(generator, casters, cache, expander);
  useCasterList(entry, map, size, camera, camera ? generator.getLight().getShadowDirection() : null);
}

function cascadedList(generator: CascadedShadowGenerator, casters: readonly AbstractMesh[], cache: CascadeCache | null, expander: () => CascadeExpander | null): CasterList {
  const split = cache && { wanted: cache.wanted, standing: cache.standing, moves: (mesh: AbstractMesh) => watchOf(casters).moves(mesh) };
  return listFor(generator, (layer) => generator.getCascadeTransformMatrix(layer), expander, (...args) => {
    // ADR 0781 §7: while the scene's cluster casters are drawn into these cascades, their instances' classic casters aren't.
    const scene = generator.getLight().getScene();
    const list = cascadeCasterList(...args, split, () => clusterShadowsOf(scene)?.drawsInto(generator as unknown as ClusterShadowCascades) ?? false);
    return cache?.wrap(list) ?? list;
  });
}

/** A directional light's single map (no cascades): the casters in its box, big enough to see (ADR 0710). */
function cullDirectional(generator: ShadowGenerator, expander: () => CascadeExpander | null, size: CasterSize | null): void {
  const map = generator.getShadowMap();
  if (!map) return;
  const entry = cascadeLists.get(generator) ?? directionalList(generator, expander);
  useCasterList(entry, map, size, null, null);
}

/** Its own function: a closure in the per-frame caller would allocate its context on every call. */
function directionalList(generator: ShadowGenerator, expander: () => CascadeExpander | null): CasterList {
  return listFor(generator, () => generator.getTransformMatrix(), expander, cascadeCasterList);
}

/** Makes a map's caster list on first use (`cascadeCasterList`'s arguments). */
type ListMaker = (transformOf: (layer: number) => Matrix | null, expander: () => CascadeExpander | null, size: () => CasterSize | null, view: () => ShadowedView | null) => CustomRenderList;

function listFor(generator: ShadowGenerator, transformOf: (layer: number) => Matrix | null, expander: () => CascadeExpander | null, make: ListMaker): CasterList {
  const made: CasterList = { list: null as unknown as CustomRenderList, size: null, view: null, viewed: { camera: null as unknown as Camera, direction: null as unknown as Vector3 } };
  made.list = make(transformOf, expander, () => made.size, () => made.view);
  cascadeLists.set(generator, made);
  return made;
}

function useCasterList(entry: CasterList, map: RenderTargetTexture, size: CasterSize | null, camera: Camera | null, direction: Vector3 | null): void {
  entry.size = size;
  if (camera && direction) {
    entry.viewed.camera = camera;
    entry.viewed.direction = direction;
    entry.view = entry.viewed;
  } else entry.view = null;
  if (map.getCustomRenderList !== entry.list) map.getCustomRenderList = entry.list as typeof map.getCustomRenderList;
}

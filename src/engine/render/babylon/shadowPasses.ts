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
import { FrameGraphCascadedShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/csmShadowGeneratorTask.js";
import { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import { LightConstants } from "@babylonjs/core/Lights/lightConstants.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Graphics } from "../Graphics";
import { biasCascadesByTexel, type CascadedGenerator } from "./cascadeBias";
import { CascadeCache, CasterWatch } from "./cascadeCache";
import { clusterShadowsOf, type ClusterShadowCascades } from "./clusterShadows";
import "./cascadesGuard";
import "./shadowReadiness"; // a caster's shadow draw that is the same as last frame's skips Babylon's define rebuild
import { LocalCasters, localShadowFrame } from "./localShadows";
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
export function addShadowTask(graph: FrameGraph, s: ShadowRequest, i: number, camera: TargetCamera, casters: FrameGraphObjectList): FrameGraphShadowGeneratorTask {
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
    task.lambda = 0.8;
    task.cascadeBlendPercentage = 0.1;
    task.shadowMaxZ = s.shadowMaxZ;
  }
  graph.addTask(task);
  return task;
}

/**
 * Each frame: every light's filter and bias, its cascades' reach, and each cascade's casters (only those that reach it,
 * compacted by `expander`'s casters that stand for many); a point or spot light's map is drawn only when it changed
 * (`localShadows.ts`). `oneView`: only the camera the cascades follow reads them this frame, so a caster whose shadow
 * can't fall in its view is left out (ADR 0733).
 */
export function updateShadowTasks(tasks: readonly FrameGraphShadowGeneratorTask[], shadows: readonly ShadowRequest[], expander: () => CascadeExpander | null, drawUndrawn = false, oneView = false): void {
  let read: readonly AbstractMesh[] | null = null; // the list `localCasters` holds
  let changed: number[] | null = null; // where still casters changed (ADR 0741), read once
  shadows.forEach((s, i) => {
    const task = tasks[i];
    // ADR 0699: a Light that's off keeps its map, undrawn; drawn anyway while the warm-up draws (`drawUndrawn`), so the
    // shadow-depth variants of every light type compile with the rest, as Unreal precaches them.
    let drawn = s.drawn || drawUndrawn;
    // ADR 0702: a point or spot light's map draws its casters within reach, and only when one of them or the light changed.
    if (drawn && task && !(task instanceof FrameGraphCascadedShadowGeneratorTask) && task.shadowGenerator && task.objectList?.meshes) {
      if (read !== task.objectList.meshes) localCasters.read((read = task.objectList.meshes));
      drawn = localShadowFrame(task.shadowGenerator as ShadowGenerator, s.light, localCasters, drawUndrawn) || drawUndrawn;
    }
    if (task && task.disabled === drawn) task.disabled = !drawn;
    if (task) shadowFilter(task, s); // ADR 0688
    // The generator is built when its task records (again when its map changes): it draws only the draws that cast.
    const generator = task?.shadowGenerator as ShadowGenerator | undefined;
    if (generator && generator.customAllowRendering !== castsShadow) generator.customAllowRendering = castsShadow;
    // ADR 0542 §4: casters in a crossfade dither as on screen (once per generator).
    if (generator) fadeShadows(generator);
    if (task instanceof FrameGraphCascadedShadowGeneratorTask) {
      task.shadowMaxZ = s.shadowMaxZ;
      const generator = (task as unknown as { _shadowGenerator?: CascadedShadowGenerator })._shadowGenerator;
      const casters = task.objectList?.meshes;
      if (!generator || !casters) return;
      const cache = cacheOf(generator);
      // ADR 0781 §7: the scene's cluster casters, drawn into each cascade from their own culling (`clusterShadows.ts`).
      const clusterShadows = clusterShadowsOf(generator.getLight().getScene());
      if (cache) {
        if (!changed) {
          changed = [];
          expander()?.changes(changed);
          watchOf(casters).read(casters, expander(), changed);
          clusterShadows?.changes(changed);
        }
        cache.whole = drawUndrawn;
        cache.update(changed, `${s.bias}|${s.normalBias}|${s.kernel}|${s.casterThreshold}`);
      }
      cullCascades(generator, casters, cache, expander, sizeFor(task, s), oneView && !drawUndrawn ? task.camera : null);
      if (clusterShadows) {
        const eye = task.camera?.globalPosition;
        if (eye) eye.toArray(eyeAt);
        // The error at one shadow texel, over the tier's LOD bias as the camera views' (`meshes.ts`); ADR 0710's threshold
        // from the camera, as the classic casters'.
        const pixelError = 1 / Math.max(Graphics.tier.lodBias, 1e-3);
        clusterShadows.follow(generator as unknown as ClusterShadowCascades, eye ? eyeAt : null, s.casterThreshold, pixelError, cache);
      }
    } else if (task?.shadowGenerator && s.light.getTypeID() === LightConstants.LIGHTTYPEID_DIRECTIONALLIGHT) {
      cullDirectional(task.shadowGenerator as ShadowGenerator, expander, sizeFor(task, s));
    }
  });
}

const localCasters = new LocalCasters();
/** The camera's place, handed to the cluster shadows' culling (ADR 0710). */
const eyeAt = new Float32Array(3);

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
  task.bias = s.bias;
  task.normalBias = s.normalBias;
  const generator = task.shadowGenerator;
  if (pcss && generator && generator.contactHardeningLightSizeUVRatio !== s.lightSizeUV) generator.contactHardeningLightSizeUVRatio = s.lightSizeUV;
  // Each cascade's normal bias grows with its texel (a far cascade's lit ground shadowed itself in bands).
  if (task instanceof FrameGraphCascadedShadowGeneratorTask && task.shadowGenerator) biasCascadesByTexel(task.shadowGenerator as unknown as CascadedGenerator, s.normalBias, pcss ? "medium" : s.kernel, s.mapSize);
}

/** Each directional shadow generator's caster list, per cascade (see `shadowCulling.ts`), and the size it culls by. */
const cascadeLists = new WeakMap<ShadowGenerator, { list: CustomRenderList; size: CasterSize | null; view: ShadowedView | null }>();

/**
 * Draw into each cascade only the casters that reach it. The task makes its generator when built and
 * may make a new one when its settings change, so this checks every frame (a map lookup).
 */
function cullCascades(generator: CascadedShadowGenerator, casters: readonly AbstractMesh[], cache: CascadeCache | null, expander: () => CascadeExpander | null, size: CasterSize | null, camera: Camera | null): void {
  const split = cache && { wanted: cache.wanted, standing: cache.standing, moves: (mesh: AbstractMesh) => watchOf(casters).moves(mesh) };
  const make: ListMaker = (...args) => {
    // ADR 0781 §7: while the scene's cluster casters are drawn into these cascades, their instances' classic casters aren't.
    const scene = generator.getLight().getScene();
    const list = cascadeCasterList(...args, split, () => clusterShadowsOf(scene)?.drawsInto(generator as unknown as ClusterShadowCascades) ?? false);
    return cache?.wrap(list) ?? list;
  };
  useCasterList(generator, (layer) => generator.getCascadeTransformMatrix(layer), expander, size, camera && { camera, direction: generator.getLight().getShadowDirection() }, make);
}

/** A directional light's single map (no cascades): the casters in its box, big enough to see (ADR 0710). */
function cullDirectional(generator: ShadowGenerator, expander: () => CascadeExpander | null, size: CasterSize | null): void {
  useCasterList(generator, () => generator.getTransformMatrix(), expander, size);
}

/** Makes a map's caster list on first use (`cascadeCasterList`'s arguments). */
type ListMaker = (transformOf: (layer: number) => Matrix | null, expander: () => CascadeExpander | null, size: () => CasterSize | null, view: () => ShadowedView | null) => CustomRenderList;

function useCasterList(generator: ShadowGenerator, transformOf: (layer: number) => Matrix | null, expander: () => CascadeExpander | null, size: CasterSize | null, view: ShadowedView | null = null, make: ListMaker = cascadeCasterList): void {
  const map = generator.getShadowMap();
  if (!map) return;
  let entry = cascadeLists.get(generator);
  if (!entry) {
    const made: { list: CustomRenderList; size: CasterSize | null; view: ShadowedView | null } = { list: null as unknown as CustomRenderList, size, view };
    made.list = make(transformOf, expander, () => made.size, () => made.view);
    cascadeLists.set(generator, (entry = made));
  }
  entry.size = size;
  entry.view = view;
  if (map.getCustomRenderList !== entry.list) map.getCustomRenderList = entry.list as typeof map.getCustomRenderList;
}
